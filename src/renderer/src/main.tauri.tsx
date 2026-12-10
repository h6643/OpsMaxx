// Tauri entry: install the IPC compatibility shim BEFORE the shared renderer
// entry runs, so `bootLocale()` and every component find window.opsmaxx.
import './tauriBridge'
import './main'
