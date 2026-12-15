//! The menu's keyboard shortcuts on Linux, where there is no menu bar.
//!
//! ztide draws its own title bar there (TitleBar.tsx) with the menu behind a
//! button. GTK only honours an accelerator while its menu bar is on screen, so
//! the chords are matched here instead, on the window itself. It sees a key
//! before whatever has focus, the embedded browser included, which is the
//! precedence the menu bar had.

#[cfg(target_os = "linux")]
pub use linux::{attach, set_profile};

#[cfg(target_os = "linux")]
mod linux {
    use gtk::gdk::{self, ModifierType};
    use gtk::prelude::*;
    use std::sync::Mutex;
    use tauri::Emitter;

    static PROFILE: Mutex<String> = Mutex::new(String::new());

    pub fn set_profile(profile: &str) {
        *PROFILE.lock().unwrap_or_else(|e| e.into_inner()) = profile.to_string();
    }

    pub fn attach(window: &tauri::WebviewWindow) {
        set_profile("canopy");
        let app = window.clone();
        match window.gtk_window() {
            Ok(gtk_window) => {
                gtk_window.connect_key_press_event(move |_, event| {
                    let profile = PROFILE.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    match matched(event.state(), base_key(event), &profile) {
                        Some(id) => {
                            let _ = app.emit("menu", id);
                            gtk::glib::Propagation::Stop
                        }
                        None => gtk::glib::Propagation::Proceed,
                    }
                });
            }
            Err(e) => log::warn!("menu keys: no window to listen on: {e}"),
        }
    }

    /// The key as it reads with no modifier held: Shift turns `,` into `<` and
    /// `n` into `N`, and the manifest names the key, not the character.
    fn base_key(event: &gdk::EventKey) -> gdk::keys::Key {
        gdk::Display::default()
            .and_then(|display| gdk::Keymap::for_display(&display))
            .and_then(|keymap| {
                keymap.translate_keyboard_state(
                    event.hardware_keycode().into(),
                    ModifierType::empty(),
                    event.group().into(),
                )
            })
            .map_or_else(|| event.keyval(), |(key, ..)| key.into())
            .to_lower()
    }

    fn matched(state: ModifierType, key: gdk::keys::Key, profile: &str) -> Option<&'static str> {
        let held = state
            & (ModifierType::CONTROL_MASK
                | ModifierType::SHIFT_MASK
                | ModifierType::MOD1_MASK
                | ModifierType::SUPER_MASK);
        // Every chord has a modifier or is a function key; plain typing leaves.
        crate::MENU_SHORTCUT_IDS.iter().copied().find(|id| {
            crate::shortcuts::accel(id, profile)
                .and_then(|accel| parse(&accel))
                .is_some_and(|(mods, want)| mods == held && want == key)
        })
    }

    fn parse(accel: &str) -> Option<(ModifierType, gdk::keys::Key)> {
        let mut mods = ModifierType::empty();
        let mut key = None;
        for part in accel.split('+') {
            match part {
                "CmdOrCtrl" | "Control" => mods |= ModifierType::CONTROL_MASK,
                "Alt" => mods |= ModifierType::MOD1_MASK,
                "Shift" => mods |= ModifierType::SHIFT_MASK,
                "Super" => mods |= ModifierType::SUPER_MASK,
                "Enter" => key = Some("Return".to_string()),
                "PageUp" => key = Some("Page_Up".to_string()),
                "PageDown" => key = Some("Page_Down".to_string()),
                "," => key = Some("comma".to_string()),
                "." => key = Some("period".to_string()),
                // gdk names a letter by its character and the rest (F4, Left) as we do.
                one if one.len() == 1 => key = Some(one.to_lowercase()),
                name => key = Some(name.to_string()),
            }
        }
        let key = gdk::keys::Key::from_name(key?.as_str());
        (key != gdk::keys::constants::VoidSymbol).then_some((mods, key))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn every_menu_shortcut_names_a_key_gdk_knows() {
            for profile in ["canopy", "vscode", "jetbrains", "sublime"] {
                for id in crate::MENU_SHORTCUT_IDS {
                    if let Some(accel) = crate::shortcuts::accel(id, profile) {
                        assert!(parse(&accel).is_some(), "{id} in {profile}: {accel}");
                    }
                }
            }
        }

        #[test]
        fn a_chord_matches_exactly_and_ignores_locks() {
            let key = gdk::keys::Key::from_name;
            let ctrl = ModifierType::CONTROL_MASK;
            let shift = ModifierType::SHIFT_MASK;
            assert_eq!(matched(ctrl, key("n"), "canopy"), Some("new-launcher"));
            assert_eq!(matched(ctrl | shift, key("n"), "canopy"), Some("new-agent-workspace"));
            assert_eq!(matched(ctrl, key("comma"), "canopy"), Some("settings"));
            assert_eq!(matched(ctrl, key("Page_Down"), "canopy"), Some("next-tab"));
            // Num Lock and Caps Lock are states, not part of a chord.
            let locks = ModifierType::MOD2_MASK | ModifierType::LOCK_MASK;
            assert_eq!(matched(ctrl | locks, key("n"), "canopy"), Some("new-launcher"));
            // What a terminal needs stays with the terminal.
            for c in ["c", "v", "d", "w", "z", "m", "h", "q"] {
                assert_eq!(matched(ctrl, key(c), "canopy"), None, "ctrl+{c}");
            }
            assert_eq!(matched(ModifierType::empty(), key("n"), "canopy"), None);
        }
    }
}
