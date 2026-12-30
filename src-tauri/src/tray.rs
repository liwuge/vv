//! System tray integration so closing the main window keeps VV running in the
//! background instead of terminating the whole process.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Runtime, WindowEvent};

pub const TRAY_ID: &str = "vv-tray";
pub const MENU_SHOW: &str = "vv-tray-show";
pub const MENU_HIDE: &str = "vv-tray-hide";
pub const MENU_QUIT: &str = "vv-tray-quit";
pub const MAIN_WINDOW: &str = "main";

static QUITTING: AtomicBool = AtomicBool::new(false);

/// Whether the process is in the middle of an explicit quit request.
pub fn is_quitting() -> bool {
    QUITTING.load(Ordering::SeqCst)
}

/// Keep the macOS Dock icon in step with the main window. The tray icon
/// remains available while the window is hidden, so closing the window leaves
/// VV running as a background app without a Dock icon.
fn set_dock_icon_visible<R: Runtime>(app: &AppHandle<R>, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        // Closing to the tray turns VV into a menu-bar accessory app; showing
        // the main window makes it a regular Dock app again. This also avoids
        // tao's short Dock-visibility debounce that can drop a quick hide.
        let policy = if visible {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        if let Err(error) = app.set_activation_policy(policy) {
            eprintln!("VV：无法更新程序坞图标（{error}）");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, visible);
}

/// Bring the main window back from the background.
pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    set_dock_icon_visible(app, true);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Hide the main window while keeping the process and tray icon alive.
pub fn hide_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.hide();
    }
    set_dock_icon_visible(app, false);
}

/// Quit only when explicitly requested (tray menu).
pub fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Whether a window close request should be turned into "hide to tray".
pub fn should_hide_on_close() -> bool {
    !is_quitting()
}

/// Build the tray icon, its menu, and the close-to-background handler.
pub fn setup<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, MENU_SHOW, "显示 VV", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, MENU_HIDE, "隐藏窗口", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出 VV", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &hide, &quit])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("VV 媒体资料库")
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SHOW => show_main_window(app),
            MENU_HIDE => hide_main_window(app),
            MENU_QUIT => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    install_close_handler(app);
    Ok(())
}

/// Turn the main window's close button into hide-to-tray.
pub fn install_close_handler<R: Runtime>(app: &App<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let app_for_close = app.handle().clone();
        let window_for_close = window.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if should_hide_on_close() {
                    api.prevent_close();
                    let _ = window_for_close.hide();
                    set_dock_icon_visible(&app_for_close, false);
                }
            }
        });
    }
}

/// Reopen the window when the dock icon is clicked on macOS.
pub fn handle_run_event<R: Runtime>(app: &AppHandle<R>, event: tauri::RunEvent) {
    #[cfg(target_os = "macos")]
    if let tauri::RunEvent::Reopen { .. } = event {
        show_main_window(app);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, event);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_ids_and_menu_ids_are_distinct_and_stable() {
        let ids = [TRAY_ID, MENU_SHOW, MENU_HIDE, MENU_QUIT, MAIN_WINDOW];
        let mut unique = ids.to_vec();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), ids.len());
        assert_eq!(TRAY_ID, "vv-tray");
        assert_eq!(MAIN_WINDOW, "main");
    }
}
