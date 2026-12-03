import { useRef, useState, type ReactNode } from "react";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { SecretRefValue } from "@queryeer/api/security/Security";
import {
  cloneConnection,
  connectionLabel,
  newConnection,
  parseConnectionString,
  parseConnections,
  serializeConnection,
  validateConnection,
  type CopySecrets,
  type MongoConnection
} from "./connections.js";

export type TestConnectionResult = { ok: true; version: string } | { ok: false; message: string };

type Props = {
  value: unknown;
  readonly: boolean;
  setValue: (next: unknown) => void;
  /** Host components: CollectionSettingsListEditor, useCollectionSettingsPersistence and PasswordFieldInput. */
  components: PluginContext["components"];
  testConnection: (connection: Record<string, unknown>) => Promise<TestConnectionResult>;
  /** The host's `settings.copySecrets`, so a clone gets its own copy of the password. */
  copySecrets: CopySecrets;
  /**
   * The host's `settings.storeSecret` (Queryeer 0.25+), so a pasted connection string's password goes to the vault;
   * undefined on an older Queryeer, where the user types it into Password.
   */
  storeSecret?: (plaintext: string) => Promise<SecretRefValue>;
};

/** MongoDB connections in the host's list/detail settings editor, with plugin-rendered detail fields. */
export function ConnectionsSettingsEditor({ value, readonly, setValue, components, testConnection, copySecrets, storeSecret }: Props): JSX.Element {
  const { CollectionSettingsListEditor, PasswordFieldInput, useCollectionSettingsPersistence } = components;
  const [rows, setRows] = useState<MongoConnection[]>(() => parseConnections(value));
  const [selectedId, setSelectedId] = useState<string | undefined>(() => rows[0]?.connectionId);
  const [testState, setTestState] = useState<Record<string, { running: boolean; result?: TestConnectionResult }>>({});
  // A pasted connection string is applied at once and not kept: it may hold a password
  const [uriDraft, setUriDraft] = useState("");
  const [uriNotice, setUriNotice] = useState<{ connectionId: string; error: boolean; text: string } | undefined>(undefined);
  // The host hook also flushes a pending debounced save when the settings view unmounts
  const { persistNow, persistDebounced } = useCollectionSettingsPersistence<MongoConnection>({
    persist: (next) => setValue(next.map(serializeConnection))
  });

  // The latest rows, for changes that land after a re-render: a password field's async vault write, or a clone waiting
  // for its password to be copied. Building on `rows` there would drop rows added since.
  const rowsRef = useRef(rows);

  const commit = (next: MongoConnection[], debounce: boolean, nextSelectedId?: string): void => {
    rowsRef.current = next;
    setRows(next);
    if (nextSelectedId !== undefined) {
      setSelectedId(nextSelectedId);
    }
    if (debounce) {
      persistDebounced(next);
    } else {
      persistNow(next);
    }
  };

  const update = (connectionId: string, patch: Partial<MongoConnection>): void => {
    commit(rowsRef.current.map((row) => (row.connectionId === connectionId ? { ...row, ...patch } : row)), true);
    setTestState((state) => ({ ...state, [connectionId]: { running: false } }));
  };

  const add = (): void => {
    const row = newConnection();
    commit([...rowsRef.current, row], false, row.connectionId);
  };

  const clone = async (connectionId: string): Promise<void> => {
    const source = rowsRef.current.find((row) => row.connectionId === connectionId);
    if (source) {
      const copy = await cloneConnection(source, copySecrets);
      commit([...rowsRef.current, copy], false, copy.connectionId);
    }
  };

  const remove = (connectionId: string): void => {
    const current = rowsRef.current;
    const index = current.findIndex((row) => row.connectionId === connectionId);
    const next = current.filter((row) => row.connectionId !== connectionId);
    commit(next, false, next[index]?.connectionId ?? next[index - 1]?.connectionId ?? "");
  };

  const runTest = async (row: MongoConnection): Promise<void> => {
    persistNow(rows);
    setTestState((state) => ({ ...state, [row.connectionId]: { running: true } }));
    let result: TestConnectionResult;
    try {
      result = await testConnection(serializeConnection(row));
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    setTestState((state) => ({ ...state, [row.connectionId]: { running: false, result } }));
  };

  const renderDetails = (id: string | undefined): ReactNode => {
    const selected = rows.find((row) => row.connectionId === id);
    if (!selected) {
      return <div className="qmongo-muted">Select or add a connection.</div>;
    }
    const errors = validateConnection(selected);
    const test = testState[selected.connectionId];
    const fill = async (uri: string): Promise<void> => {
      const connectionId = selected.connectionId;
      const parsed = parseConnectionString(uri);
      if ("error" in parsed) {
        setUriNotice({ connectionId, error: true, text: parsed.error });
        return;
      }
      // Every field the string covers is replaced, so fields it leaves out are cleared rather than kept from before.
      // The other fields are filled at once, whatever happens to the password.
      update(connectionId, { username: undefined, authDatabase: "admin", defaultDatabase: undefined, options: undefined, ...parsed.fields });
      setUriDraft("");
      if (parsed.password === undefined) {
        setUriNotice({ connectionId, error: false, text: "Filled from the connection string." });
        return;
      }
      if (!storeSecret) {
        setUriNotice({
          connectionId,
          error: false,
          text: "Filled from the connection string. Type its password into Password below: this Queryeer can't store it in the vault for you."
        });
        return;
      }
      setUriNotice({ connectionId, error: false, text: "Filled from the connection string. Storing its password in the vault…" });
      try {
        const password = await storeSecret(parsed.password);
        // `update` builds on the latest rows, so rows changed while the vault asked to be unlocked are kept
        if (rowsRef.current.some((row) => row.connectionId === connectionId)) {
          update(connectionId, { password });
        }
        setUriNotice({ connectionId, error: false, text: "Filled from the connection string, password included." });
      } catch {
        // Not unlocked, or not stored: the host has already said why
        setUriNotice({
          connectionId,
          error: false,
          text: "Filled from the connection string, except the password: it wasn't stored in the vault. Type it into Password below."
        });
      }
    };
    const notice = uriNotice?.connectionId === selected.connectionId ? uriNotice : undefined;
    return (
      <div className="qmongo-detail" role="group" aria-label="MongoDB connection details">
        <Field id="qmongo-uri" label="Fill from connection string (optional)">
          <input id="qmongo-uri" className="qmongo-input" value={uriDraft} readOnly={readonly} spellCheck={false} autoComplete="off"
            placeholder="Paste mongodb://… or mongodb+srv://…"
            onChange={(e) => setUriDraft(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (pasted.trim()) {
                e.preventDefault();
                void fill(pasted);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && uriDraft.trim()) {
                e.preventDefault();
                void fill(uriDraft);
              }
            }} />
          {notice && <div className={notice.error ? "qmongo-error" : "qmongo-muted"} role="status">{notice.text}</div>}
        </Field>
        <Field id="qmongo-title" label="Title (optional)">
          <input id="qmongo-title" className="qmongo-input" value={selected.title ?? ""} readOnly={readonly} placeholder="Production"
            onChange={(e) => update(selected.connectionId, { title: e.target.value })} />
        </Field>
        <Field id={`qmongo-color-${selected.connectionId}`} label="Color (optional)">
          <div className="qmongo-color">
            <label className="qmongo-color-swatch-wrapper" title="Set or change the color shown on this connection's tabs and status label">
              <input id={`qmongo-color-${selected.connectionId}`} type="color" className="qmongo-color-input" value={selected.color ?? "#000000"}
                disabled={readonly} onChange={(e) => update(selected.connectionId, { color: e.target.value })} />
              <span className="qmongo-color-swatch" style={{ backgroundColor: selected.color ?? "transparent" }} />
            </label>
            {selected.color && (
              <button type="button" className="qmongo-button" disabled={readonly} title="Clear color" aria-label="Clear color"
                onClick={() => update(selected.connectionId, { color: undefined })}>×</button>
            )}
          </div>
        </Field>
        <Field id="qmongo-hosts" label={selected.srv ? "SRV host" : "Hosts"} error={errors.hosts}>
          <input id="qmongo-hosts" className="qmongo-input" value={selected.hosts} readOnly={readonly}
            placeholder={selected.srv ? "cluster0.example.mongodb.net" : "host1:27017,host2:27017"}
            onChange={(e) => update(selected.connectionId, { hosts: e.target.value })} />
        </Field>
        <Check id="qmongo-srv" label="Use DNS seed list (mongodb+srv://)" checked={selected.srv} readonly={readonly}
          onChange={(srv) => update(selected.connectionId, { srv, tls: srv ? true : selected.tls })} />
        <Field id="qmongo-username" label="Username (optional)">
          <input id="qmongo-username" className="qmongo-input" value={selected.username ?? ""} readOnly={readonly} autoComplete="off"
            onChange={(e) => update(selected.connectionId, { username: e.target.value })} />
        </Field>
        <Field id={`qmongo-password-${selected.connectionId}`} label="Password">
          <PasswordFieldInput inputId={`qmongo-password-${selected.connectionId}`} valueRef={selected.password} readonly={readonly}
            onChangeRef={(password) => update(selected.connectionId, { password })} />
        </Field>
        <Field id="qmongo-auth-db" label="Authentication database">
          <input id="qmongo-auth-db" className="qmongo-input" value={selected.authDatabase ?? ""} readOnly={readonly} placeholder="admin"
            onChange={(e) => update(selected.connectionId, { authDatabase: e.target.value })} />
        </Field>
        <Check id="qmongo-tls" label="TLS" checked={selected.tls} readonly={readonly}
          onChange={(tls) => update(selected.connectionId, { tls, tlsAllowInvalidCertificates: tls ? selected.tlsAllowInvalidCertificates : false })} />
        <Check id="qmongo-tls-invalid" label="Allow invalid certificates (insecure)" checked={selected.tlsAllowInvalidCertificates}
          readonly={readonly || !selected.tls} error={errors.tlsAllowInvalidCertificates}
          onChange={(tlsAllowInvalidCertificates) => update(selected.connectionId, { tlsAllowInvalidCertificates })} />
        <Field id="qmongo-default-db" label="Default database (optional)">
          <input id="qmongo-default-db" className="qmongo-input" value={selected.defaultDatabase ?? ""} readOnly={readonly} placeholder="Used when a file has no database selected"
            onChange={(e) => update(selected.connectionId, { defaultDatabase: e.target.value })} />
        </Field>
        <Field id="qmongo-options" label="Extra URI options (optional)" error={errors.options}>
          <input id="qmongo-options" className="qmongo-input" value={selected.options ?? ""} readOnly={readonly} placeholder="replicaSet=rs0&readPreference=secondary"
            onChange={(e) => update(selected.connectionId, { options: e.target.value })} />
        </Field>
        <Check id="qmongo-enabled" label="Enabled" checked={selected.enabled} readonly={readonly}
          onChange={(enabled) => update(selected.connectionId, { enabled })} />
        <div className="qmongo-test">
          <button type="button" className="qmongo-button" disabled={test?.running || Object.keys(errors).length > 0}
            onClick={() => void runTest(selected)}>
            {test?.running ? "Testing…" : "Test connection"}
          </button>
          {test?.result && (
            <span className={test.result.ok ? "qmongo-ok" : "qmongo-error"}>
              {test.result.ok ? `Connected (MongoDB ${test.result.version})` : test.result.message}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="qmongo-settings">
      <div className="qmongo-muted">
        Connections used by MongoDB query files (<code>.mongo</code>). Passwords are stored in the Queryeer vault, never in settings.
      </div>
      <CollectionSettingsListEditor
        items={rows.map((row) => ({
          id: row.connectionId,
          label: connectionLabel(row),
          subtitle: row.srv ? `mongodb+srv://${row.hosts}` : row.hosts,
          invalid: Object.keys(validateConnection(row)).length > 0
        }))}
        selectedId={selectedId}
        readonly={readonly}
        addLabel="Add Connection"
        onSelect={setSelectedId}
        onAdd={add}
        onClone={clone}
        onDelete={remove}
        renderDetails={renderDetails}
      />
    </div>
  );
}

function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: ReactNode }): JSX.Element {
  return (
    <div className="qmongo-field">
      <label className="qmongo-label" htmlFor={id}>{label}</label>
      {children}
      {error && <div className="qmongo-error">{error}</div>}
    </div>
  );
}

function Check({ id, label, checked, readonly, error, onChange }: {
  id: string;
  label: string;
  checked: boolean;
  readonly: boolean;
  error?: string;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <div className="qmongo-field">
      <label className="qmongo-check" htmlFor={id}>
        <input id={id} type="checkbox" checked={checked} disabled={readonly} onChange={(e) => onChange(e.target.checked)} />
        <span>{label}</span>
      </label>
      {error && <div className="qmongo-error">{error}</div>}
    </div>
  );
}
