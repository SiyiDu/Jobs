import React, { useEffect, useState } from "react";
import { Button, Input, Label, TextField } from "@heroui/react";
import { accountOperation } from "./account-settings.js";
import { bookKey, editRow, promptKey, saveSite } from "./account-book.js";
import { mirrorAccount } from "./account-sync.js";

function useStored(storage, key) {
  const [value, set] = useState(/** @type {any} */ (undefined));
  useEffect(() => {
    set(undefined);
    if (!key || !storage || !chrome.storage.onChanged) return;
    let live = true;
    const load = () =>
      void storage
        .get(key)
        .then((data) => {
          if (live) set(data[key]);
        })
        .catch(() => {});
    const changed = (changes, area) => {
      if (area === storageName() && changes[key]) load();
    };
    const storageName = () =>
      storage === chrome.storage.local ? "local" : "session";
    chrome.storage.onChanged.addListener(changed);
    load();
    return () => {
      live = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [key, storage]);
  return value;
}

export function AccountSavePrompt({ tabId }) {
  const key = tabId && promptKey(tabId);
  const prompt = useStored(chrome.storage?.session, key);
  if (!prompt?.ready || prompt.expires <= Date.now()) return null;
  return <Confirm key={prompt.id} tabId={tabId} prompt={prompt} />;
}

function Confirm({ tabId, prompt }) {
  const [manual, setManual] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const key = promptKey(tabId);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        void chrome.storage.session.get(key).then((value) => {
          if (/** @type {{id?:string}} */ (value[key])?.id === prompt.id)
            return chrome.storage.session.remove(key);
        });
      },
      Math.max(0, prompt.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [prompt.id, tabId]);
  async function finish(save) {
    if (busy) return;
    setBusy(true);
    try {
      await accountOperation(chrome.storage.local, async () => {
        const pending =
          /** @type {{ready:boolean,id:string,expires:number,documentId:string}} */ (
            (await chrome.storage.session.get(key))[key]
          );
        if (
          !pending?.ready ||
          pending.id !== prompt.id ||
          pending.expires <= Date.now()
        )
          return;
        if (save) {
          if (manual) await saveSite(chrome.storage.local, pending, password);
          else {
            const result = await chrome.tabs
              .sendMessage(
                tabId,
                { type: "jobs:save-current-account", prompt: pending },
                { documentId: pending.documentId },
              )
              .catch(() => null);
            if (!result?.ok) {
              setManual(true);
              return;
            }
          }
        }
        if (!save)
          await chrome.tabs
            .sendMessage(
              tabId,
              { type: "jobs:forget-current-account", prompt: pending },
              { documentId: pending.documentId },
            )
            .catch(() => {});
        await chrome.storage.session.remove(key);
      });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="popup-section" aria-label="保存网站密码">
      <strong>为 {JSON.parse(prompt.key)[0]} 保存新密码？</strong>
      <p className="popup-hint">
        {JSON.parse(prompt.key)[1]} · 仅用于这个网站。连接 Jobs
        后会同步到你的其他设备。
      </p>
      {manual && (
        <TextField value={password} onChange={setPassword}>
          <Label>原登录页已离开，请重新输入刚才的密码</Label>
          <Input type="password" maxLength={1024} autoComplete="off" />
        </TextField>
      )}
      {error && <p role="alert">记录已变化或保存失败，请重新登录后再试。</p>}
      <Button
        isDisabled={busy || (manual && !password)}
        onPress={() => void finish(true)}
      >
        保存
      </Button>
      <Button
        isDisabled={busy}
        variant="ghost"
        onPress={() => void finish(false)}
      >
        这次不保存
      </Button>
    </section>
  );
}

export function AccountSyncState() {
  const book = useStored(chrome.storage?.local, bookKey);
  const status = useStored(chrome.storage?.local, "jobsAccountStatus");
  const pair = useStored(chrome.storage?.local, "jobsSyncV1");
  const conflict = Object.keys(book?.rows || {}).find(
    (key) => book.rows[key].alternative !== undefined,
  );
  const [error, setError] = useState(false);
  async function resolve(keepLocal) {
    try {
      await accountOperation(chrome.storage.local, async () => {
        const values = await chrome.storage.local.get([
          bookKey,
          "autofillAccount",
        ]);
        const current =
          /** @type {ReturnType<typeof import("./account-book.js").emptyBook> & {rows:Record<string,any>}} */ (
            values[bookKey]
          );
        const row = current.rows[conflict];
        if (
          row.version !== book.rows[conflict].version ||
          row.alternative === undefined
        )
          return;
        const value = row.alternative;
        delete row.alternative;
        if (keepLocal) editRow(current, conflict, value);
        await chrome.storage.local.set({
          [bookKey]: current,
          ...mirrorAccount(current, values.autofillAccount),
        });
      });
    } catch {
      setError(true);
    }
  }
  const pending = Object.values(book?.rows || {}).some((row) => row.pending);
  return (
    <>
      <p className="popup-hint">
        {!pair?.token ||
        !pair.profileToken ||
        !pair.accountToken ||
        pair.disabled
          ? "仅本机可用。登录 Jobs 网站后可连接同步。"
          : status === "retry"
            ? "同步暂时失败，将自动重试。"
            : conflict
              ? "账号修改有冲突，请选择要保留的版本。"
              : pending || status !== "ok"
                ? "正在同步账号…"
                : "账号已同步"}
      </p>
      {conflict && (
        <div>
          <p>
            两台设备修改了
            {conflict === "default"
              ? "默认账号"
              : JSON.parse(conflict).join(" · ")}
            ，当前使用云端版本。
          </p>
          <Button type="button" onPress={() => void resolve(false)}>
            保留云端
          </Button>
          <Button
            type="button"
            variant="secondary"
            onPress={() => void resolve(true)}
          >
            使用本机修改
          </Button>
          {error && <p role="alert">保存失败，请重试。</p>}
        </div>
      )}
    </>
  );
}
