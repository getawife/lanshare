import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, session, shell, } from "electron";
import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import crypto from "node:crypto";
import electronUpdater from "electron-updater";
const { autoUpdater } = electronUpdater;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const default_backend_port = 43821;
const backend_port_count = 10;
const settings_path = path.join(app.getPath("userData"), "lanshare-settings.json");
let backend_process = null;
let backend_url = `http://127.0.0.1:${default_backend_port}`;
let main_window = null;
let backend_port = default_backend_port;
let admin_token = null;
function auth_headers() {
    return admin_token ? { "X-Lanshare-Token": admin_token } : {};
}
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.setFeedURL({
    provider: "github",
    owner: "getawife",
    repo: "lanshare",
});
autoUpdater.on("checking-for-update", () => {
    main_window?.webContents.send("update:checking");
});
autoUpdater.on("update-available", (info) => {
    main_window?.webContents.send("update:available", {
        version: info.version,
    });
});
autoUpdater.on("update-not-available", () => {
    main_window?.webContents.send("update:not-available");
});
autoUpdater.on("download-progress", (progress) => {
    main_window?.webContents.send("update:progress", {
        percent: progress.percent,
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total,
    });
});
autoUpdater.on("update-downloaded", (info) => {
    main_window?.webContents.send("update:downloaded", {
        version: info.version,
    });
});
autoUpdater.on("error", (error) => {
    console.error("[Updater Error]", error);
    main_window?.webContents.send("update:error", {
        message: error.message,
    });
});
const dev_server_origin = "http://127.0.0.1:5173";
function is_app_url(url) {
    if (!app.isPackaged)
        return url.startsWith(dev_server_origin);
    return url.startsWith(pathToFileURL(path.join(__dirname, "../dist")).href);
}
function is_trusted_sender(event) {
    if (!main_window || event.sender !== main_window.webContents)
        return false;
    return is_app_url(event.senderFrame?.url ?? "");
}
function secure_handle(channel, listener) {
    ipcMain.handle(channel, (event, ...args) => {
        if (!is_trusted_sender(event))
            throw new Error("Untrusted IPC sender");
        return listener(event, ...args);
    });
}
function secure_on(channel, listener) {
    ipcMain.on(channel, (event, ...args) => {
        if (!is_trusted_sender(event))
            return;
        listener(event, ...args);
    });
}
const allowed_backend_routes = new Set([
    "/api/transfer",
    "/api/cancel-transfer",
    "/api/cancel-receive",
]);
const allowed_themes = [
    "default_light",
    "default_dark",
    "green_light",
    "green_dark",
    "blue_light",
    "blue_dark",
];
function normalize_theme(theme) {
    if (typeof theme !== "string")
        return "default_light";
    if (allowed_themes.includes(theme))
        return theme;
    if (theme === "dark")
        return "default_dark";
    return "default_light";
}
const windows_executable_extensions = new Set([
    ".bat",
    ".cmd",
    ".com",
    ".cpl",
    ".exe",
    ".hta",
    ".js",
    ".jse",
    ".lnk",
    ".msi",
    ".msp",
    ".pif",
    ".ps1",
    ".psm1",
    ".scr",
    ".vbe",
    ".vbs",
    ".wsf",
    ".wsh",
]);
function is_executable_file(file_path, mode) {
    if (process.platform === "win32") {
        return windows_executable_extensions.has(path.extname(file_path).toLowerCase());
    }
    return (mode & 0o111) !== 0;
}
async function validate_folder_open_target(target) {
    if (!path.isAbsolute(target)) {
        throw new Error("Only absolute paths can be opened.");
    }
    const resolved = path.resolve(target);
    const parsed = path.parse(resolved);
    const components = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
    let current = parsed.root;
    let stats = await fs.lstat(parsed.root);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new Error("The selected path has an invalid root.");
    }
    for (let index = 0; index < components.length; index += 1) {
        current = path.join(current, components[index]);
        stats = await fs.lstat(current);
        if (stats.isSymbolicLink()) {
            throw new Error("Cannot open a symbolic link.");
        }
        if (index < components.length - 1 && !stats.isDirectory()) {
            throw new Error("The selected path is not a directory.");
        }
    }
    if (!stats || (!stats.isDirectory() && !stats.isFile())) {
        throw new Error("The selected path is not a regular file or directory.");
    }
    if (stats.isFile() && is_executable_file(resolved, stats.mode)) {
        throw new Error("Cannot open an executable file.");
    }
    return { path: resolved, is_directory: stats.isDirectory() };
}
function sanitize_settings(input, base) {
    const raw = (input && typeof input === "object" ? input : {});
    const out = { ...base };
    const text = (key, max) => {
        const value = raw[key];
        if (typeof value === "string")
            out[key] = value.trim().slice(0, max);
    };
    const flag = (key) => {
        if (typeof raw[key] === "boolean")
            out[key] = raw[key];
    };
    text("deviceName", 64);
    text("currentNetwork", 100);
    flag("autoStart");
    flag("showNotifications");
    flag("askBeforeAccepting");
    flag("autoAcceptTrusted");
    flag("requireCodeBeforeTransfer");
    if (typeof raw.downloadFolder === "string") {
        const folder = raw.downloadFolder.trim();
        if (folder === "" || path.isAbsolute(folder))
            out.downloadFolder = folder;
    }
    out.theme = normalize_theme(raw.theme ?? out.theme);
    return out;
}
secure_on("update:install", () => {
    autoUpdater.quitAndInstall();
});
async function read_settings() {
    try {
        const raw = await fs.readFile(settings_path, "utf8");
        return JSON.parse(raw);
    }
    catch {
        return null;
    }
}
async function write_settings(settings) {
    await fs.mkdir(path.dirname(settings_path), { recursive: true });
    await fs.writeFile(settings_path, JSON.stringify(settings, null, 2), "utf8");
}
function apply_auto_start(enabled) {
    if (!app.isPackaged)
        return;
    app.setLoginItemSettings({
        openAtLogin: enabled,
    });
}
async function show_notification(title, body) {
    if (!Notification.isSupported())
        return;
    if (main_window && main_window.isFocused())
        return;
    const saved = await read_settings();
    if (saved && saved.showNotifications === false)
        return;
    const notification = new Notification({ title, body });
    notification.on("click", () => {
        if (!main_window) {
            create_window();
            return;
        }
        if (main_window.isMinimized())
            main_window.restore();
        main_window.show();
        main_window.focus();
    });
    notification.show();
}
function backend_binary_path() {
    const backend_root = path.join(process.resourcesPath, "backend");
    if (process.platform === "win32") {
        const candidates = [
            path.join(backend_root, "windows", process.arch, "lanshare-backend.exe"),
            path.join(backend_root, "windows", "lanshare-backend.exe"),
            path.join(backend_root, "lanshare-backend.exe"),
        ];
        return (candidates.find((candidate) => fsSync.existsSync(candidate)) ??
            candidates[0]);
    }
    if (process.platform === "darwin") {
        const candidates = [
            path.join(backend_root, "macos", process.arch, "lanshare-backend"),
            path.join(backend_root, "macos", "lanshare-backend"),
            path.join(backend_root, "lanshare-backend"),
        ];
        return (candidates.find((candidate) => fsSync.existsSync(candidate)) ??
            candidates[0]);
    }
    if (process.platform === "linux") {
        const candidates = [
            path.join(backend_root, "linux", process.arch, "lanshare-backend"),
            path.join(backend_root, "linux", "lanshare-backend"),
            path.join(backend_root, "lanshare-backend"),
        ];
        return (candidates.find((candidate) => fsSync.existsSync(candidate)) ??
            candidates[0]);
    }
    throw new Error(`Unsupported platform: ${process.platform}`);
}
let backend_status = {
    state: "stopped",
    url: backend_url,
};
const backend_logs = [];
function append_backend_log(chunk) {
    const lines = chunk.split(/\r?\n/).filter((line) => line.trim().length > 0);
    for (const line of lines) {
        console.log(`[Backend Log] ${line}`);
        backend_logs.push(line);
        if (backend_logs.length > 100) {
            backend_logs.shift();
        }
    }
}
function analyze_backend_error() {
    const full_log = backend_logs.join("\n").toLowerCase();
    if (full_log.includes("address may already be in use") ||
        full_log.includes("address already in use") ||
        full_log.includes("bind: only one usage of each socket address") ||
        full_log.includes("wsaeaddrinuse")) {
        return {
            code: "PORT_IN_USE",
            error: `Backend port ${backend_port} could not be bound.`,
        };
    }
    if (full_log.includes("permission denied") ||
        full_log.includes("access is denied") ||
        full_log.includes("wsaeacces") ||
        full_log.includes("firewall")) {
        return {
            code: "BLOCKED_BY_FIREWALL",
            error: "Lanshare backend access was blocked by system permissions or security software.",
        };
    }
    if (full_log.includes("cannot find") ||
        full_log.includes("no such file or directory") ||
        full_log.includes("executable file not found")) {
        return {
            code: "BINARY_NOT_FOUND",
            error: "The Lanshare backend executable could not be found.",
        };
    }
    return {
        code: "BACKEND_CRASH",
        error: "Backend process terminated unexpectedly on startup.",
    };
}
function set_backend_port(port) {
    backend_port = port;
    backend_url = `http://127.0.0.1:${port}`;
}
async function start_backend() {
    if (backend_process && !backend_process.killed) {
        return backend_status;
    }
    backend_logs.length = 0;
    set_backend_port(default_backend_port);
    backend_status = {
        state: "starting",
        url: backend_url,
    };
    const binary = backend_binary_path();
    const is_packaged = app.isPackaged;
    const command = is_packaged ? binary : "go";
    const args = is_packaged ? [] : ["run", "."];
    const development_cwd = path.resolve(__dirname, "../../backend");
    if (is_packaged && !fsSync.existsSync(binary)) {
        backend_status = {
            state: "error",
            url: backend_url,
            code: "BINARY_NOT_FOUND",
            error: `Packaged backend binary was not found at: ${binary}`,
            errorDetails: "Expected backend executable does not exist.",
        };
        return backend_status;
    }
    if (!is_packaged && !fsSync.existsSync(development_cwd)) {
        backend_status = {
            state: "error",
            url: backend_url,
            code: "BINARY_NOT_FOUND",
            error: `Backend development directory was not found at: ${development_cwd}`,
            errorDetails: "Expected Go backend directory does not exist.",
        };
        return backend_status;
    }
    try {
        if (!admin_token) {
            admin_token = crypto.randomBytes(16).toString("hex");
        }
        backend_process = spawn(command, args, {
            cwd: is_packaged ? path.dirname(binary) : development_cwd,
            windowsHide: true,
            stdio: "pipe",
            env: {
                ...process.env,
                GOTOOLCHAIN: "local",
                LANSHARE_HTTP_PORT: String(default_backend_port),
                LANSHARE_ADMIN_TOKEN: admin_token,
                LANSHARE_USER_DATA_DIR: app.getPath("userData"),
            },
        });
    }
    catch (err) {
        const error_msg = err?.message || String(err);
        backend_status = {
            state: "error",
            url: backend_url,
            code: err?.code === "ENOENT" ? "BINARY_NOT_FOUND" : "UNKNOWN",
            error: `Failed to spawn backend process: ${error_msg}`,
            errorDetails: error_msg,
        };
        return backend_status;
    }
    backend_process.stdout?.on("data", (data) => {
        append_backend_log(data.toString());
    });
    backend_process.stderr?.on("data", (data) => {
        append_backend_log(data.toString());
    });
    backend_process.on("error", (err) => {
        console.error("[Backend Process Error]", err);
        const code = err?.code === "ENOENT" ? "BINARY_NOT_FOUND" : "UNKNOWN";
        backend_status = {
            state: "error",
            url: backend_url,
            code,
            error: `Backend process error: ${err.message}`,
            errorDetails: backend_logs.join("\n") || err.stack || err.message,
        };
    });
    backend_process.on("exit", (code, signal) => {
        console.log(`[Backend Exit] code=${code} signal=${signal}`);
        backend_process = null;
        if (backend_status.state === "starting" ||
            backend_status.state === "running") {
            const analyzed = analyze_backend_error();
            backend_status = {
                state: "error",
                url: backend_url,
                code: analyzed.code,
                error: analyzed.error,
                errorDetails: backend_logs.join("\n") ||
                    `Process exited with code ${code}, signal ${signal}`,
            };
        }
    });
    return await wait_for_backend();
}
async function wait_for_backend() {
    for (let i = 0; i < 60; i += 1) {
        if (backend_status.state === "error") {
            return backend_status;
        }
        const probes = await Promise.all(Array.from({ length: backend_port_count }, async (_, offset) => {
            const port = default_backend_port + offset;
            try {
                const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
                    headers: auth_headers(),
                    signal: AbortSignal.timeout(500),
                });
                if (!response.ok)
                    return null;
                return { port, health_data: await response.json() };
            }
            catch {
                return null;
            }
        }));
        const backend = probes.find((probe) => probe !== null);
        if (backend) {
            set_backend_port(backend.port);
            backend_status = {
                state: "running",
                url: backend_url,
                diagnostics: backend.health_data.diagnostics,
                networkWarnings: backend.health_data.diagnostics?.warnings ?? [],
            };
            return backend_status;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (backend_status.state === "starting") {
        backend_status = {
            state: "error",
            url: backend_url,
            code: "HEALTHCHECK_TIMEOUT",
            error: "Backend service did not respond to local health checks.",
            errorDetails: backend_logs.join("\n") ||
                `No response received on 127.0.0.1 ports ${default_backend_port}-${default_backend_port + backend_port_count - 1} within timeout.`,
        };
    }
    return backend_status;
}
async function push_settings_to_backend() {
    try {
        const s = (await read_settings()) ?? {};
        const cfg = {
            deviceName: s.deviceName ?? "Lanshare Desktop",
            askBeforeAccepting: s.askBeforeAccepting ?? true,
            autoAcceptTrusted: s.autoAcceptTrusted ?? false,
            requireCodeBeforeTransfer: s.requireCodeBeforeTransfer ?? false,
            downloadFolder: s.downloadFolder ?? "",
        };
        const headers = {
            "Content-Type": "application/json",
        };
        if (admin_token) {
            headers["X-Lanshare-Token"] = admin_token;
        }
        await fetch(`${backend_url}/api/settings`, {
            method: "POST",
            headers,
            body: JSON.stringify(cfg),
        });
    }
    catch (e) {
        console.warn("push_settings_to_backend failed:", e);
    }
}
async function stop_backend() {
    if (!backend_process) {
        backend_status = {
            state: "stopped",
            url: backend_url,
        };
        return;
    }
    const proc = backend_process;
    backend_process = null;
    try {
        if (process.platform === "win32" && proc.pid) {
            spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], {
                windowsHide: true,
                stdio: "ignore",
            });
        }
        else {
            proc.kill("SIGTERM");
        }
    }
    catch {
        try {
            proc.kill();
        }
        catch { }
    }
    backend_status = {
        state: "stopped",
        url: backend_url,
    };
}
const preload_path = path.join(__dirname, "preload.cjs");
console.log("[Electron Init] Target preload path:", preload_path);
if (!fsSync.existsSync(preload_path)) {
    throw new Error(`Preload script not found: ${preload_path}`);
}
function create_window() {
    main_window = new BrowserWindow({
        width: 1120,
        height: 760,
        minWidth: 860,
        minHeight: 620,
        frame: false,
        backgroundColor: "#101318",
        icon: path.join(__dirname, "../src/assets/icon.png"),
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            webviewTag: false,
            preload: preload_path,
        },
    });
    main_window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    main_window.webContents.on("will-navigate", (event, url) => {
        if (!is_app_url(url))
            event.preventDefault();
    });
    main_window.webContents.on("will-attach-webview", (event) => {
        event.preventDefault();
    });
    main_window.webContents.on("preload-error", (_event, failed_preload_path, error) => {
        console.error("[Electron] PRELOAD ERROR");
        console.error("[Electron] Path:", failed_preload_path);
        console.error("[Electron] Error:", error);
    });
    main_window.on("closed", () => {
        main_window = null;
    });
    if (!app.isPackaged) {
        void main_window.loadURL("http://127.0.0.1:5173");
    }
    else {
        void main_window.loadFile(path.join(__dirname, "../dist/index.html"));
    }
}
secure_handle("backend:get-url", () => backend_url);
secure_handle("backend:events-url", () => `${backend_url}/api/events?token=${encodeURIComponent(admin_token ?? "")}`);
secure_handle("backend:status", async () => {
    if (backend_status.state === "running") {
        try {
            const response = await fetch(`${backend_url}/api/health`, {
                headers: auth_headers(),
            });
            if (response.ok) {
                const data = await response.json().catch(() => ({}));
                backend_status.diagnostics = data.diagnostics;
                backend_status.networkWarnings = data.diagnostics?.warnings ?? [];
            }
            else {
                backend_status.state = "error";
                backend_status.error =
                    "Backend health check returned an unhealthy response.";
            }
        }
        catch {
            backend_status.state = "error";
            backend_status.error =
                "Could not communicate with local backend service.";
        }
    }
    return backend_status;
});
secure_handle("backend:restart", async () => {
    await stop_backend();
    return await start_backend();
});
secure_on("window:minimize", () => {
    main_window?.minimize();
});
secure_on("window:maximize", () => {
    if (!main_window)
        return;
    if (main_window.isMaximized()) {
        main_window.unmaximize();
    }
    else {
        main_window.maximize();
    }
});
secure_on("window:close", () => {
    main_window?.close();
});
async function folder_size(root) {
    let total = 0;
    const pending = [root];
    while (pending.length > 0) {
        const current = pending.pop();
        let entries;
        try {
            entries = await fs.readdir(current, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const entry of entries) {
            const full_path = path.join(current, entry.name);
            if (entry.isDirectory()) {
                pending.push(full_path);
            }
            else if (entry.isFile()) {
                try {
                    total += (await fs.stat(full_path)).size;
                }
                catch {
                    void 0;
                }
            }
        }
    }
    return total;
}
secure_handle("files:select", async () => {
    const result = await dialog.showOpenDialog({
        properties: ["openFile", "multiSelections"],
    });
    if (result.canceled)
        return null;
    return result.filePaths.map((file_path) => {
        const stats = fsSync.statSync(file_path);
        return {
            name: path.basename(file_path),
            path: file_path,
            size: stats.size,
            is_dir: stats.isDirectory(),
        };
    });
});
secure_handle("folder:select", async () => {
    const result = await dialog.showOpenDialog({
        properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) {
        return null;
    }
    const folder_path = result.filePaths[0];
    return {
        name: path.basename(folder_path),
        path: folder_path,
        size: await folder_size(folder_path),
        is_dir: true,
    };
});
secure_handle("settings:get", async () => {
    const settings = sanitize_settings(await read_settings(), {
        deviceName: "Lanshare Desktop",
        autoStart: false,
        showNotifications: true,
        downloadFolder: "",
        askBeforeAccepting: true,
        autoAcceptTrusted: false,
        requireCodeBeforeTransfer: false,
        currentNetwork: "Unknown",
        theme: "default_light",
    });
    nativeTheme.themeSource =
        settings.theme === "default_dark" ||
            settings.theme === "green_dark" ||
            settings.theme === "blue_dark"
            ? "dark"
            : "light";
    return settings;
});
secure_handle("settings:save", async (_event, settings) => {
    const clean = sanitize_settings(settings, (await read_settings()) ?? {});
    await write_settings(clean);
    const theme = clean.theme;
    nativeTheme.themeSource =
        theme === "default_dark" ||
            theme === "green_dark" ||
            theme === "blue_dark"
            ? "dark"
            : "light";
    if (typeof clean.autoStart === "boolean") {
        apply_auto_start(clean.autoStart);
    }
    try {
        await push_settings_to_backend();
    }
    catch (e) {
        console.warn("Failed to push settings to backend:", e);
    }
    return true;
});
secure_handle("backend:fetch", async (_event, path_name, init) => {
    if (typeof path_name !== "string" ||
        !allowed_backend_routes.has(path_name.split("?")[0] ?? "")) {
        throw new Error("Invalid backend path");
    }
    const headers = {};
    if (init?.headers) {
        Object.assign(headers, init.headers);
    }
    if (admin_token) {
        headers["X-Lanshare-Token"] = admin_token;
    }
    const method = init?.method === "POST" ? "POST" : "GET";
    const response = await fetch(`${backend_url}${path_name}`, {
        method,
        headers,
        ...(method === "POST" && typeof init?.body === "string"
            ? { body: init.body }
            : {}),
    });
    const text = await response.text();
    return {
        ok: response.ok,
        status: response.status,
        body: text,
    };
});
secure_handle("transfer:respond", async (_event, transfer_id, accept) => {
    const headers = {
        "Content-Type": "application/json",
    };
    if (admin_token) {
        headers["X-Lanshare-Token"] = admin_token;
    }
    const response = await fetch(`${backend_url}/api/respond-transfer`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            transferId: transfer_id,
            accept,
        }),
    });
    const text = await response.text();
    return {
        ok: response.ok,
        status: response.status,
        body: text,
    };
});
secure_handle("trust:list", async () => {
    const headers = {};
    if (admin_token) {
        headers["X-Lanshare-Token"] = admin_token;
    }
    const response = await fetch(`${backend_url}/api/trust`, { headers });
    const text = await response.text();
    return {
        ok: response.ok,
        status: response.status,
        body: text,
    };
});
secure_handle("trust:set", async (_event, peer_id, trusted) => {
    const headers = {
        "Content-Type": "application/json",
    };
    if (admin_token) {
        headers["X-Lanshare-Token"] = admin_token;
    }
    const response = await fetch(`${backend_url}/api/trust`, {
        method: "POST",
        headers,
        body: JSON.stringify({ peerId: peer_id, trusted }),
    });
    const text = await response.text();
    return {
        ok: response.ok,
        status: response.status,
        body: text,
    };
});
secure_handle("backend:state", async () => {
    const response = await fetch(`${backend_url}/api/state`, {
        headers: auth_headers(),
    });
    return response.json();
});
secure_handle("folder:open", async (_event, folder_path) => {
    if (folder_path !== undefined && typeof folder_path !== "string") {
        throw new Error("Invalid folder path.");
    }
    const target = folder_path === undefined || folder_path === ""
        ? app.getPath("downloads")
        : folder_path;
    const validated = await validate_folder_open_target(target);
    if (!validated.is_directory) {
        shell.showItemInFolder(validated.path);
        return true;
    }
    const error = await shell.openPath(validated.path);
    if (error)
        throw new Error(`Unable to open folder: ${error}`);
    return true;
});
secure_handle("notify", async (_event, title, body) => {
    if (typeof title !== "string" || typeof body !== "string")
        return false;
    await show_notification(title.slice(0, 120), body.slice(0, 300));
    return true;
});
const has_single_instance_lock = app.requestSingleInstanceLock();
if (!has_single_instance_lock) {
    app.quit();
}
else {
    app.on("second-instance", () => {
        if (!main_window)
            return;
        if (main_window.isMinimized())
            main_window.restore();
        main_window.focus();
    });
}
app.whenReady().then(async () => {
    if (!has_single_instance_lock)
        return;
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    await start_backend();
    try {
        await push_settings_to_backend();
    }
    catch (e) {
        console.warn("Failed to push settings to backend:", e);
    }
    const saved = await read_settings();
    apply_auto_start(Boolean(saved?.autoStart));
    create_window();
    if (app.isPackaged) {
        await autoUpdater.checkForUpdatesAndNotify();
    }
    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            create_window();
        }
    });
});
app.on("before-quit", () => {
    void stop_backend();
});
app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});
