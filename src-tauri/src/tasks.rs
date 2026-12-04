use crate::storage::{fault, Result, BUSY};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use uuid::Uuid;
#[derive(Default, Clone)]
pub struct Tasks(Arc<Mutex<Option<Running>>>);
struct Running {
    id: Uuid,
    cancel: Arc<AtomicBool>,
}
pub struct Job {
    pub id: Uuid,
    cancel: Arc<AtomicBool>,
    owner: Tasks,
}
impl Tasks {
    pub fn begin(&self) -> Result<Job> {
        let mut slot = self.0.lock().map_err(|_| BUSY)?;
        if slot.is_some() {
            return Err(BUSY);
        }
        let id = Uuid::new_v4();
        let cancel = Arc::new(AtomicBool::new(false));
        *slot = Some(Running {
            id,
            cancel: cancel.clone(),
        });
        Ok(Job {
            id,
            cancel,
            owner: self.clone(),
        })
    }
    pub fn cancel(&self, id: Uuid) -> Result<bool> {
        let slot = self.0.lock().map_err(|_| BUSY)?;
        if let Some(r) = slot.as_ref().filter(|r| r.id == id) {
            r.cancel.store(true, Ordering::Release);
            return Ok(true);
        }
        Ok(false)
    }
}
impl Job {
    pub fn checkpoint(&self) -> Result<()> {
        if self.cancel.load(Ordering::Acquire) {
            Err(fault("CANCELLED", "已取消检查"))
        } else {
            Ok(())
        }
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.owner.0.lock() {
            *slot = None
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_is_scoped() {
        let tasks = Tasks::default();
        let job = tasks.begin().unwrap();
        assert!(tasks.begin().is_err());
        assert!(!tasks.cancel(Uuid::new_v4()).unwrap());
        assert!(tasks.cancel(job.id).unwrap());
        assert_eq!(job.checkpoint().unwrap_err().code, "CANCELLED");
        drop(job);
        let next = tasks.begin().unwrap();
        next.checkpoint().unwrap();
    }
}
