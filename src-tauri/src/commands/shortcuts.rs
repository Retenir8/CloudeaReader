use crate::{library_commands::run, store_commands::AppState};
use cloudea_reader::storage::{fault, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Shortcuts {
    import: String,
    settings: String,
    pet: String,
    reflow: String,
    zoom_in: String,
    zoom_out: String,
    fit: String,
    fullscreen: String,
}

impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            import: "Ctrl+KeyO".into(),
            settings: "Ctrl+KeyK".into(),
            pet: "Ctrl+KeyJ".into(),
            reflow: "Ctrl+Shift+KeyR".into(),
            zoom_in: "Ctrl+Equal".into(),
            zoom_out: "Ctrl+Minus".into(),
            fit: "Ctrl+Digit0".into(),
            fullscreen: "F11".into(),
        }
    }
}

fn valid_key(chord: &str) -> bool {
    let mut parts = chord.split('+').peekable();
    let mut order = 0;
    let mut modified = false;
    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            let function = part.strip_prefix('F').is_some_and(|value| {
                matches!(
                    value,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "11" | "12"
                )
            });
            let letter = matches!(part.as_bytes(), [b'K', b'e', b'y', b'A'..=b'Z']);
            let digit = matches!(part.as_bytes(), [b'D', b'i', b'g', b'i', b't', b'0'..=b'9']);
            let navigation = matches!(
                part,
                "Equal"
                    | "Minus"
                    | "ArrowUp"
                    | "ArrowDown"
                    | "ArrowLeft"
                    | "ArrowRight"
                    | "PageUp"
                    | "PageDown"
                    | "Home"
                    | "End"
                    | "BracketLeft"
                    | "BracketRight"
                    | "Comma"
                    | "Period"
                    | "Slash"
                    | "Semicolon"
                    | "Quote"
                    | "Backquote"
                    | "Backslash"
            );
            return function || (modified && (letter || digit || navigation));
        }
        let next = match part {
            "Ctrl" => 1,
            "Alt" => 2,
            "Shift" => 3,
            "Meta" => 4,
            _ => return false,
        };
        if next <= order {
            return false;
        }
        order = next;
        modified |= part != "Shift";
    }
    false
}

#[tauri::command]
pub async fn get_shortcuts(state: State<'_, AppState>) -> Result<Shortcuts> {
    run(state, |s| {
        Ok(s.repository.setting("shortcuts")?.unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn set_shortcuts(state: State<'_, AppState>, shortcuts: Shortcuts) -> Result<()> {
    let mut seen = HashSet::new();
    for key in [
        &shortcuts.import,
        &shortcuts.settings,
        &shortcuts.pet,
        &shortcuts.reflow,
        &shortcuts.zoom_in,
        &shortcuts.zoom_out,
        &shortcuts.fit,
        &shortcuts.fullscreen,
    ] {
        if !valid_key(key) {
            return Err(fault(
                "SHORTCUT_INVALID",
                "请使用 Ctrl、Alt 或 Meta 组合键，或直接使用 F1 至 F12",
            ));
        }
        if !seen.insert(key) {
            return Err(fault("SHORTCUT_CONFLICT", "这个组合键已分配给其他操作"));
        }
    }
    run(state, move |s| {
        s.repository.set_setting("shortcuts", &shortcuts)
    })
    .await
}
