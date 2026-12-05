use cloudea_reader::{
    policy::NetworkMode,
    storage::{backup, Audit, Fault, Result, Store, BUSY, IO},
    tasks::Tasks,
};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{ipc::Channel, State};
use uuid::Uuid;

#[derive(Clone)]
pub struct AppState {
    root: PathBuf,
    store: Arc<Mutex<Option<Store>>>,
    pub(crate) tasks: Tasks,
}
impl AppState {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            store: Default::default(),
            tasks: Tasks::default(),
        }
    }
    pub(crate) fn with_store<T>(&self, f: impl FnOnce(&mut Store) -> Result<T>) -> Result<T> {
        let mut slot = self.store.lock().map_err(|_| BUSY)?;
        if slot.is_none() {
            *slot = Some(backup::open_active(&self.root)?)
        }
        f(slot.as_mut().unwrap())
    }

    pub(crate) fn restore_backup(&self, path: &std::path::Path, password: &str) -> Result<()> {
        let _job = self.tasks.begin()?;
        let mut slot = self.store.lock().map_err(|_| BUSY)?;
        if slot.is_none() {
            match backup::open_active(&self.root) {
                Ok(store) => *slot = Some(store),
                Err(error) if error == BUSY => return Err(error),
                Err(_) => {}
            }
        }
        *slot = Some(backup::restore(&self.root, path, password)?);
        Ok(())
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStatus {
    network_mode: NetworkMode,
    licensed: bool,
}
#[tauri::command]
pub async fn get_storage_status(state: State<'_, AppState>) -> Result<StorageStatus> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| {
            Ok(StorageStatus {
                network_mode: s.repository.network_mode()?,
                licensed: s.license_status()?.licensed,
            })
        })
    })
    .await
    .map_err(|_| IO)?
}
#[tauri::command]
pub async fn set_network_mode(state: State<'_, AppState>, mode: NetworkMode) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| s.repository.set_network_mode(mode))
    })
    .await
    .map_err(|_| IO)?
}
#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Update {
    Progress { verified: u64 },
    Finished { verified: u64 },
    Failed { error: Fault },
}
#[tauri::command]
pub fn start_storage_check(state: State<'_, AppState>, events: Channel<Update>) -> Result<String> {
    let job = state.tasks.begin()?;
    let id = job.id.to_string();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let check = || {
            let blobs = state.with_store(|s| Ok(s.blobs.clone()))?;
            let mut last = None;
            let verified = blobs.verify(|n| {
                job.checkpoint()?;
                if last != Some(n) {
                    events
                        .send(Update::Progress { verified: n })
                        .map_err(|_| IO)?;
                    last = Some(n)
                }
                Ok(())
            })?;
            job.checkpoint()?;
            state.with_store(|s| s.audit(Audit::Checked))?;
            Ok(verified)
        };
        let update = match check() {
            Ok(verified) => Update::Finished { verified },
            Err(error) => Update::Failed { error },
        };
        drop(job);
        let _ = events.send(update);
    });
    Ok(id)
}
#[tauri::command]
pub fn cancel_storage_check(state: State<'_, AppState>, task_id: String) -> Result<bool> {
    let id = Uuid::parse_str(&task_id).map_err(|_| cloudea_reader::storage::RANGE)?;
    state.tasks.cancel(id)
}
