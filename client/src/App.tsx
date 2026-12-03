import React, { useEffect, useState } from "react";
import { TitleBar } from "./components/TitleBar/TitleBar.tsx";
import { Navigation, view_tab } from "./components/Navigation/Navigation.tsx";
import { BackendStatusBanner } from "./components/BackendStatusBanner/BackendStatusBanner.tsx";
import UpdateUI from "./components/updateUI/updateUI.tsx";
import { IncomingTransfer } from "./components/IncomingTransfer/IncomingTransfer.tsx";
import { TransferCodeConfirmation } from "./components/TransferCodeConfirmation/TransferCodeConfirmation.tsx";
import { visually_hidden } from "./shared/a11y.ts";
import { TrustVerification } from "./components/TrustVerification/Trustverification.tsx";
import { Home } from "./pages/Home.tsx";
import { Transfers } from "./pages/Transfers.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { get_error_code_help } from "./shared/error_code_help.ts";
import {
  app_settings,
  backend_status,
  device,
  file_item,
  os_name,
  transfer_record,
} from "./shared/types.ts";

type app_notice = {
  id: string;
  title: string;
  details: string;
  code?: string | undefined;
  created_at: number;
};

type pending_transfer_confirmation = {
  device: device;
  files: file_item[];
  transfer_id: string;
  code: string;
};

export const App: React.FC = () => {
  const [active_tab, set_active_tab] = useState<view_tab>("devices");
  const [devices_map, set_devices_map] = useState<Map<string, device>>(
    new Map(),
  );
  const devices_map_ref = React.useRef(devices_map);
  const [is_connected, set_is_connected] = useState(false);
  const [backend_status, set_backend_status] = useState<backend_status | null>(
    null,
  );
  const [is_restarting_backend, set_is_restarting_backend] = useState(false);
  const [discovery_status, set_discovery_status] = useState<
    "discovering" | "found" | "empty"
  >("discovering");
  const [active_transfer, set_active_transfer] = useState<transfer_record>();
  const [pending_incoming_transfers, set_pending_incoming_transfers] = useState<
    transfer_record[]
  >([]);
  const [announcement, set_announcement] = useState("");
  const [self_fingerprint, set_self_fingerprint] = useState("");
  const [pending_trust, set_pending_trust] = useState<device | null>(null);
  const [pending_outgoing_confirmation, set_pending_outgoing_confirmation] =
    useState<pending_transfer_confirmation | null>(null);
  const [transfer_history, set_transfer_history] = useState<transfer_record[]>(
    [],
  );
  const [notices, set_notices] = useState<app_notice[]>([]);
  const [expanded_notice_id, set_expanded_notice_id] = useState<string | null>(
    null,
  );
  const [settings, set_settings] = useState<app_settings>({
    deviceName: "Lanshare",
    autoStart: false,
    showNotifications: true,
    downloadFolder: "",
    askBeforeAccepting: true,
    autoAcceptTrusted: false,
    requireCodeBeforeTransfer: false,
    currentNetwork: "Unknown",
    theme: "default_light",
  });
  const [settings_loaded, set_settings_loaded] = useState(false);

  useEffect(() => {
    devices_map_ref.current = devices_map;
  }, [devices_map]);

  const upsert_transfer_record = (record: transfer_record) => {
    const history_record = { ...record };
    delete history_record.confirmation_code;
    set_transfer_history((prev) => {
      const next = prev.filter((item) => item.id !== record.id);
      return [history_record, ...next];
    });
  };

  const safe_text = (value: string) =>
    value
      .replace(/https?:\/\/[^\s]+/g, "[redacted-url]")
      .replace(/[A-Za-z]:\\[^\s]+/g, "[redacted-path]")
      .replace(/\/(?:[^/\s]+\/)*[^/\s]+/g, "[redacted-path]")
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[redacted-ip]");

  const push_notice = (notice: Omit<app_notice, "id" | "created_at">) => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    set_notices((prev) =>
      [{ id, created_at: Date.now(), ...notice }, ...prev].slice(0, 3),
    );
    window.setTimeout(() => {
      set_notices((prev) => prev.filter((item) => item.id !== id));
    }, 10000);
  };

  const parse_error_body = async (response?: { body?: string }) => {
    if (!response?.body)
      return {
        code: undefined as string | undefined,
        message: "Something went wrong",
      };
    try {
      const parsed = JSON.parse(response.body) as {
        code?: string;
        message?: string;
      };
      return {
        code: typeof parsed.code === "string" ? parsed.code : undefined,
        message:
          typeof parsed.message === "string"
            ? parsed.message
            : "Something went wrong",
      };
    } catch {
      return {
        code: undefined,
        message: safe_text(response.body || "Something went wrong"),
      };
    }
  };

  const resolve_device_os = (
    peer_id?: string,
    os_value?: unknown,
  ): os_name | undefined => {
    const known_os = [
      "Windows 10",
      "Windows 11",
      "macOS",
      "Linux",
      "iOS",
      "Android",
    ];
    const value =
      typeof os_value === "string" && known_os.includes(os_value)
        ? os_value
        : peer_id
          ? devices_map_ref.current.get(peer_id)?.os
          : undefined;
    if (
      value === "Windows 10" ||
      value === "Windows 11" ||
      value === "macOS" ||
      value === "Linux" ||
      value === "iOS" ||
      value === "Android"
    ) {
      return value;
    }
    return undefined;
  };

  const record_from_transfer_event = (payload: any): transfer_record | null => {
    if (!payload?.id) return null;
    const files: file_item[] = Array.isArray(payload.files)
      ? payload.files.map((file: any) => ({
          name:
            file.name ??
            (typeof file.relativePath === "string"
              ? (file.relativePath.split(/[\\/]/).pop() ?? "File")
              : "File"),
          path: file.path ?? "",
          size: Number(file.size ?? file.sizeBytes ?? 0),
          is_dir: Boolean(file.isDir ?? file.isDirectory),
        }))
      : [];
    const total_size = files.reduce(
      (sum: number, file: file_item) => sum + file.size,
      0,
    );
    const total_size_bytes = Number(payload.totalSizeBytes ?? total_size);
    const bytes_transferred = Number(
      payload.bytesTransferred ??
        (payload.state === "completed" ? total_size_bytes : 0),
    );
    const peer_id =
      typeof payload.peerId === "string" ? payload.peerId : undefined;
    const device_os = resolve_device_os(
      peer_id,
      payload.deviceOs ?? payload.os,
    );
    return {
      id: String(payload.id),
      direction: payload.direction === "incoming" ? "incoming" : "outgoing",
      peer_id,
      device_name: payload.deviceName ?? payload.peerName ?? "Nearby device",
      ...(device_os ? { device_os } : {}),
      files,
      total_size_bytes,
      bytes_transferred,
      speed_bytes_per_sec: Number(payload.speedBytesPerSec ?? 0),
      state: payload.state ?? "pending",
      timestamp: new Date(),
      error_message: payload.errorMessage,
    };
  };

  const [is_refreshing, set_is_refreshing] = useState(false);

  const handle_refresh_devices = async () => {
    set_is_refreshing(true);
    set_discovery_status("discovering");
    await fetch_state();
    setTimeout(() => {
      set_is_refreshing(false);
    }, 700);
  };

  const fetch_state = async () => {
    try {
      const status = await window.electronAPI?.getBackendStatus?.();
      if (status) {
        set_backend_status(status);
      }
      const state = await window.electronAPI?.getBackendState?.();
      const peers: any[] = state?.peers ?? [];
      const own_fingerprint = state?.device?.certFp;
      if (typeof own_fingerprint === "string") {
        set_self_fingerprint(own_fingerprint);
      }

      set_devices_map((prev_map) => {
        const next_map = new Map(prev_map);
        const current_ids = new Set<string>();
        for (const peer of peers) {
          const normalized: device = {
            ...peer,
            is_trusted: Boolean(peer.is_trusted ?? peer.trusted),
            requireCodeBeforeTransfer: Boolean(
              peer.settings?.requireCodeBeforeTransfer,
            ),
          };
          current_ids.add(normalized.id);
          next_map.set(normalized.id, normalized);
        }

        for (const id of next_map.keys()) {
          if (!current_ids.has(id)) {
            next_map.delete(id);
          }
        }

        return next_map;
      });

      set_is_connected(true);
      set_discovery_status(peers.length > 0 ? "found" : "empty");
    } catch {
      set_is_connected(false);
      set_discovery_status("discovering");
      const status = await window.electronAPI?.getBackendStatus?.();
      if (status) set_backend_status(status);
    }
  };

  const apply_trust_change = async (peer: device, trusted: boolean) => {
    set_devices_map((prev_map) => {
      const existing = prev_map.get(peer.id);
      if (!existing) return prev_map;
      const next_map = new Map(prev_map);
      next_map.set(peer.id, { ...existing, is_trusted: trusted });
      return next_map;
    });

    try {
      const response = await window.electronAPI?.setTrusted?.(peer.id, trusted);
      if (!response?.ok) {
        throw new Error(response?.body || "Failed to update trust");
      }
    } catch (err) {
      set_devices_map((prev_map) => {
        const existing = prev_map.get(peer.id);
        if (!existing) return prev_map;
        const next_map = new Map(prev_map);
        next_map.set(peer.id, { ...existing, is_trusted: !trusted });
        return next_map;
      });
      const details =
        err instanceof Error ? safe_text(err.message) : "Unknown error";
      push_notice({
        title: trusted ? "Could not trust device" : "Could not remove trust",
        details,
      });
    }
  };

  const handle_toggle_trust = (peer: device, trusted: boolean) => {
    if (trusted && !peer.is_trusted) {
      set_pending_trust(peer);
      return;
    }
    void apply_trust_change(peer, trusted);
  };

  const handle_restart_backend = async () => {
    set_is_restarting_backend(true);
    try {
      const status = await window.electronAPI?.restartBackend?.();
      if (status) {
        set_backend_status(status);
      }
      await fetch_state();
    } catch (err: any) {
      push_notice({
        title: "Restart Failed",
        details: err?.message || "Failed to restart backend engine.",
      });
    } finally {
      set_is_restarting_backend(false);
    }
  };

  useEffect(() => {
    void fetch_state();
    const timer = window.setInterval(fetch_state, 3000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    window.electronAPI?.getSettings().then((saved) => {
      if (saved) set_settings((prev) => ({ ...prev, ...saved }));
      set_settings_loaded(true);
    });
  }, []);

  useEffect(() => {
    let source: EventSource | undefined;
    let cancelled = false;

    const connect_events = async () => {
      const events_url = await window.electronAPI?.getEventsUrl?.();
      if (cancelled || !events_url) return;
      source = new EventSource(events_url);

      source.addEventListener("peer", (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data);
          const raw = payload?.data;
          if (!raw || !raw.id) return;

          const new_device: device = {
            ...raw,
            is_trusted: Boolean(raw.is_trusted ?? raw.trusted),
            requireCodeBeforeTransfer: Boolean(
              raw.settings?.requireCodeBeforeTransfer,
            ),
          };

          set_devices_map((prev_map) => {
            const next_map = new Map(prev_map);
            next_map.set(new_device.id, new_device);
            return next_map;
          });

          set_discovery_status("found");
        } catch {
          void 0;
        }
      });

      source.addEventListener("transfer", (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data);
          const record = record_from_transfer_event(payload?.data);
          if (!record) return;
          upsert_transfer_record(record);

          if (record.state === "transferring") {
            set_active_transfer(record);
            return;
          }

          if (
            record.state === "completed" ||
            record.state === "failed" ||
            record.state === "cancelled"
          ) {
            if (record.direction === "incoming") {
              set_pending_incoming_transfers((current) =>
                current.filter((item) => item.id !== record.id),
              );
            }
            set_active_transfer((current) =>
              current?.id === record.id ? undefined : current,
            );

            const file_count = record.files.length;
            const file_word = file_count === 1 ? "file" : "files";

            if (record.state === "cancelled") {
              set_announcement(`Transfer with ${record.device_name} cancelled`);
            }

            if (record.state === "completed") {
              const title =
                record.direction === "outgoing"
                  ? "Transfer complete"
                  : "Files received";
              const body =
                record.direction === "outgoing"
                  ? `Sent ${file_count} ${file_word} to ${record.device_name}`
                  : `Received ${file_count} ${file_word} from ${record.device_name}`;
              void window.electronAPI?.notify?.(title, body);
              set_announcement(body);
            } else if (record.state === "failed") {
              set_announcement(`Transfer with ${record.device_name} failed`);
              void window.electronAPI?.notify?.(
                "Transfer failed",
                `Could not transfer ${file_word} with ${record.device_name}`,
              );
            }
          }
        } catch {
          void 0;
        }
      });

      source.addEventListener("security-warning", (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data)?.data;
          const message =
            typeof payload?.message === "string"
              ? payload.message.slice(0, 300)
              : "A device on your network behaved unexpectedly.";
          push_notice({ title: "Security warning", details: message });
          set_announcement(`Security warning. ${message}`);
          void window.electronAPI?.notify?.(
            "Lanshare security warning",
            message,
          );
        } catch {
          void 0;
        }
      });

      source.addEventListener("incoming-transfer-request", (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data)?.data;
          if (!payload || !payload.transferId) return;
          const files: file_item[] = Array.isArray(payload.files)
            ? payload.files.map((f: any) => ({
                name:
                  f.name ??
                  (typeof f.relativePath === "string"
                    ? (f.relativePath.split(/[\\/]/).pop() ?? "File")
                    : "File"),
                path: "",
                size: Number(f.size ?? 0),
                is_dir: Boolean(f.isDir ?? false),
              }))
            : [];
          const sender_id =
            typeof payload.peerId === "string" ? payload.peerId : "";
          const device_os = resolve_device_os(sender_id);
          const record: transfer_record = {
            id: String(payload.transferId),
            direction: "incoming",
            peer_id: sender_id || undefined,
            device_name:
              payload.deviceName ?? payload.peerId ?? "Nearby device",
            ...(device_os ? { device_os } : {}),
            files,
            total_size_bytes: files.reduce((s, f) => s + f.size, 0),
            bytes_transferred: 0,
            speed_bytes_per_sec: 0,
            state: "pending",
            timestamp: new Date(),
            ...(payload.requireCodeBeforeTransfer &&
            typeof payload.confirmationCode === "string"
              ? { confirmation_code: payload.confirmationCode }
              : {}),
          };
          upsert_transfer_record(record);
          set_pending_incoming_transfers((current) =>
            current.some((item) => item.id === record.id)
              ? current
              : [...current, record],
          );

          let sender_is_trusted = false;
          if (sender_id) {
            sender_is_trusted = Boolean(
              devices_map_ref.current.get(sender_id)?.is_trusted,
            );
          }

          if (!sender_is_trusted) {
            const file_count = record.files.length;
            const file_word = file_count === 1 ? "file" : "files";
            void window.electronAPI?.notify?.(
              `${record.device_name} wants to send you ${file_count} ${file_word}`,
              "Open Lanshare to accept or decline.",
            );
          }
        } catch {
          void 0;
        }
      });
    };

    void connect_events();
    return () => {
      cancelled = true;
      source?.close();
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
  }, [settings.theme]);

  useEffect(() => {
    if (!settings_loaded) return;
    void window.electronAPI?.saveSettings(settings);
  }, [settings, settings_loaded]);

  const request_transfer_code_confirmation = (
    device: device,
    files: file_item[],
    transfer_id: string,
  ) => {
    const random_value = new Uint32Array(1);
    window.crypto.getRandomValues(random_value);
    const code_value = random_value[0];
    if (code_value === undefined) {
      push_notice({
        title: "Could not generate transfer code",
        details: "Try initiating the transfer again.",
      });
      return;
    }
    set_pending_outgoing_confirmation({
      device,
      files,
      transfer_id,
      code: String(code_value % 1000000).padStart(6, "0"),
    });
  };

  const handle_initiate_transfer = async (
    device: device,
    files: file_item[],
    transfer_id = String(Date.now()),
    confirmation_code?: string,
  ) => {
    if (!files.length) return;
    const requires_confirmation =
      settings.requireCodeBeforeTransfer ||
      Boolean(device.requireCodeBeforeTransfer) ||
      Boolean(confirmation_code);
    if (requires_confirmation && !confirmation_code) {
      request_transfer_code_confirmation(device, files, transfer_id);
      return;
    }
    const total_size = files.reduce(
      (sum: number, file: file_item) => sum + file.size,
      0,
    );
    const record: transfer_record = {
      id: transfer_id,
      direction: "outgoing",
      peer_id: device.id,
      device_name: device.name,
      device_os: device.os,
      files,
      total_size_bytes: total_size,
      bytes_transferred: 0,
      speed_bytes_per_sec: 0,
      state: "transferring",
      timestamp: new Date(),
    };
    set_active_transfer(record);

    try {
      const response = await window.electronAPI?.fetchBackend?.(
        "/api/transfer",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            transferId: transfer_id,
            peerId: device.id,
            confirmationCode: confirmation_code,
            requireCodeBeforeTransfer: requires_confirmation,
            files: files.map((file) => ({
              path: file.path,
              name: file.name,
              size: file.size,
              isDir: file.is_dir,
            })),
          }),
        },
      );

      if (!response?.ok) {
        const parsed = await parse_error_body(response);
        if (parsed.code === "B-P011" && !confirmation_code) {
          set_active_transfer(undefined);
          request_transfer_code_confirmation(device, files, transfer_id);
          return;
        }
        if (parsed.code === "B-T011") {
          return;
        }
        push_notice({
          title: parsed.code
            ? `Transfer failed (${parsed.code})`
            : "Transfer failed",
          code: parsed.code ?? undefined,
          details: parsed.message,
        });
        const failed = {
          ...record,
          state: "failed" as const,
          error_message: parsed.message,
        };
        set_active_transfer(undefined);
        upsert_transfer_record(failed);
        return;
      }
    } catch (error) {
      const failed = { ...record, state: "failed" as const };
      set_active_transfer(undefined);
      upsert_transfer_record(failed);
      const details =
        error instanceof Error ? safe_text(error.message) : "Unknown error";
      push_notice({
        title: "Transfer failed",
        details,
      });
    }
  };

  const handle_cancel_transfer = async () => {
    const current = active_transfer;
    if (!current) return;
    const route =
      current.direction === "outgoing"
        ? "/api/cancel-transfer"
        : "/api/cancel-receive";
    try {
      const response = await window.electronAPI?.fetchBackend?.(
        route,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transferId: current.id }),
        },
      );
      if (!response?.ok) {
        const parsed = await parse_error_body(response);
        push_notice({
          title: "Could not cancel transfer",
          details: parsed.message,
          code: parsed.code,
        });
      }
    } catch (error) {
      push_notice({
        title: "Could not cancel transfer",
        details:
          error instanceof Error ? safe_text(error.message) : "Unknown error",
      });
    }
  };

  const handle_incoming_response = async (
    transfer_id: string,
    accept: boolean,
  ) => {
    const response = await window.electronAPI?.transferRespond?.(
      transfer_id,
      accept,
    );
    if (response?.ok) {
      set_pending_incoming_transfers((current) =>
        current.filter((item) => item.id !== transfer_id),
      );
      return;
    }
    const parsed = await parse_error_body(response);
    push_notice({
      title: accept
        ? "Failed to accept transfer"
        : "Failed to decline transfer",
      details: parsed.message,
      code: parsed.code,
    });
  };

  const handle_retry_transfer = (record: transfer_record) => {
    if (record.direction !== "outgoing" || !record.files.length) {
      push_notice({
        title: "Cannot retry transfer",
        details:
          "Only outgoing transfers with valid source files can be retried.",
      });
      return;
    }
    const matching_device = record.peer_id
      ? devices_map.get(record.peer_id)
      : Array.from(devices_map.values()).find(
          (d) =>
            d.name.toLowerCase().trim() ===
            record.device_name.toLowerCase().trim(),
        );
    if (!matching_device || matching_device.status === "offline") {
      push_notice({
        title: "Device unavailable",
        details: `Cannot reach "${record.device_name}". Ensure the recipient device is powered on and connected to the network.`,
      });
      return;
    }
    void handle_initiate_transfer(matching_device, record.files, record.id);
  };

  const handle_open_folder = async (file_path: string) => {
    try {
      await window.electronAPI?.openFolder?.(file_path);
    } catch (error) {
      push_notice({
        title: "Unable to open location",
        details:
          error instanceof Error ? error.message : "The location could not be opened.",
      });
    }
  };

  const pending_incoming_transfer = pending_incoming_transfers[0];

  return (
    <div className="app-layout">
      <TitleBar
        is_connected={is_connected}
        discovery_status={discovery_status}
      />
      <BackendStatusBanner
        status={backend_status}
        on_restart={handle_restart_backend}
        is_restarting={is_restarting_backend}
      />
      <UpdateUI />
      <div className="content-container">
        <Navigation
          active_tab={active_tab}
          on_select_tab={set_active_tab}
          active_transfers_count={
            Number(Boolean(active_transfer)) + pending_incoming_transfers.length
          }
        />
        <main className="main-viewport">
          {active_tab === "devices" && (
            <Home
              devices={Array.from(devices_map.values())}
              on_refresh_devices={handle_refresh_devices}
              is_refreshing={is_refreshing}
              active_transfer={active_transfer}
              on_initiate_transfer={handle_initiate_transfer}
              on_cancel_transfer={handle_cancel_transfer}
              on_toggle_trust={handle_toggle_trust}
              discovery_status={discovery_status}
              is_connected={is_connected}
            />
          )}
          {active_tab === "transfers" && (
            <Transfers
              records={transfer_history}
              trusted_devices={Array.from(devices_map.values()).filter(
                (d) => d.is_trusted,
              )}
              on_clear_history={() => set_transfer_history([])}
              on_open_folder={handle_open_folder}
              on_retry_transfer={handle_retry_transfer}
              on_toggle_trust={handle_toggle_trust}
            />
          )}
          {active_tab === "settings" && (
            <SettingsPage
              settings={settings}
              device_fingerprint={self_fingerprint}
              on_update_settings={(updates) =>
                set_settings((prev) => ({ ...prev, ...updates }))
              }
            />
          )}
        </main>
      </div>
      <TrustVerification
        device={pending_trust}
        on_cancel={() => set_pending_trust(null)}
        on_confirm={(peer) => {
          set_pending_trust(null);
          void apply_trust_change(peer, true);
        }}
      />
      {pending_incoming_transfer && (
        <IncomingTransfer
          key={pending_incoming_transfer.id}
          transfer={pending_incoming_transfer}
          on_accept={() =>
            void handle_incoming_response(pending_incoming_transfer.id, true)
          }
          on_decline={() =>
            void handle_incoming_response(pending_incoming_transfer.id, false)
          }
        />
      )}
      {pending_outgoing_confirmation && (
        <TransferCodeConfirmation
          device_name={pending_outgoing_confirmation.device.name}
          code={pending_outgoing_confirmation.code}
          on_cancel={() => set_pending_outgoing_confirmation(null)}
          on_proceed={() => {
            const pending = pending_outgoing_confirmation;
            set_pending_outgoing_confirmation(null);
            void handle_initiate_transfer(
              pending.device,
              pending.files,
              pending.transfer_id,
              pending.code,
            );
          }}
        />
      )}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        style={visually_hidden}
      >
        {announcement}
      </div>
      <div
        className="notice-stack"
        aria-live="polite"
        aria-relevant="additions"
      >
        {notices.map((notice) => (
          <button
            key={notice.id}
            type="button"
            className="notice-card"
            aria-expanded={expanded_notice_id === notice.id}
            onClick={() => {
              set_expanded_notice_id((current) =>
                current === notice.id ? null : notice.id,
              );
            }}
            title="Click to expand or collapse"
          >
            <div className="notice-title">{notice.title}</div>
            <div className="notice-details">
              {expanded_notice_id === notice.id
                ? notice.code
                  ? `Error code: ${notice.code}\n${notice.details}`
                  : notice.details
                : notice.code
                  ? `Error code: ${notice.code}`
                  : "Click to view details"}
            </div>
            {expanded_notice_id === notice.id && notice.code && (
              <div className="notice-code-help">
                <strong>What this means</strong>
                <span>{get_error_code_help(notice.code).meaning}</span>
                <strong>Try this</strong>
                <span>{get_error_code_help(notice.code).next_step}</span>
              </div>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};

export default App;
