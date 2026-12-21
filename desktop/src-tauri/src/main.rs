// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  // Work around WebKitGTK DMA-BUF blank white window on Linux (Wayland/Bazzite/NVIDIA).
  // Respect an explicit user override if already set in the environment.
  #[cfg(target_os = "linux")]
  if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
  }

  mewvoice_lib::run();
}
