import type {
  CollectionSettingsListEditorProps,
  PasswordFieldInputProps,
  UseCollectionSettingsPersistence
} from "@queryeer/api/settings/SettingsExtension";
import { Fragment, useCallback, useEffect, useRef } from "react";

// Test doubles of what Queryeer hands the plugin as context.components and context.settings.copySecrets: the same
// contract, without Queryeer's vault. Queryeer's own components are tested in Queryeer.

/** Queryeer's list editor: items with Clone and Delete, Add, and the selected item's details. */
export function CollectionSettingsListEditor({
  items,
  selectedId,
  readonly,
  addLabel,
  onSelect,
  onAdd,
  onClone,
  onDelete,
  renderDetails
}: CollectionSettingsListEditorProps): JSX.Element {
  return (
    <div>
      {items.map((item) => (
        <div key={item.id}>
          <button type="button" onClick={() => onSelect(item.id)} title={item.label}>
            {item.label}
          </button>
          <button type="button" disabled={readonly} onClick={() => onClone(item.id)} title="Clone" aria-label={`Clone ${item.label}`}>
            Clone
          </button>
          <button type="button" disabled={readonly} onClick={() => onDelete(item.id)} title="Delete" aria-label={`Delete ${item.label}`}>
            Delete
          </button>
        </div>
      ))}
      <button type="button" onClick={onAdd} disabled={readonly}>
        {addLabel ?? "Add"}
      </button>
      <Fragment key={selectedId ?? ""}>{renderDetails(selectedId)}</Fragment>
    </div>
  );
}

/** Queryeer's password field, without the vault. */
export function PasswordFieldInput({ inputId, valueRef, readonly }: PasswordFieldInputProps): JSX.Element {
  const secretRef = typeof valueRef === "string" ? valueRef : valueRef?.secretRef;
  return <input id={inputId} type="password" readOnly={readonly} data-secret-ref={secretRef ?? ""} />;
}

/**
 * `context.settings.copySecrets`: `value` with every `{ secretRef }` replaced by `copy`'s copy of it, or left out
 * when it can't be copied, as Queryeer does.
 */
export function copySecretsWith(copy: (secretRef: string) => Promise<string | undefined>) {
  return async <T,>(value: T): Promise<T> => {
    const visit = async (node: unknown): Promise<unknown> => {
      if (Array.isArray(node)) {
        return Promise.all(node.map(visit));
      }
      if (node === null || typeof node !== "object") {
        return node;
      }
      const record = node as Record<string, unknown>;
      if (typeof record.secretRef === "string") {
        const copyRef = await copy(record.secretRef).catch(() => undefined);
        return copyRef ? { ...record, secretRef: copyRef } : undefined;
      }
      return Object.fromEntries(await Promise.all(Object.entries(record).map(async ([key, child]) => [key, await visit(child)] as const)));
    };
    return (await visit(value)) as T;
  };
}

/** Queryeer's settings persistence hook (context.components.useCollectionSettingsPersistence). */
export const useCollectionSettingsPersistence: UseCollectionSettingsPersistence = <T,>(options: {
  persist: (items: T[]) => void;
  debounceMs?: number;
}) => {
  const { persist, debounceMs = 300 } = options;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingItemsRef = useRef<T[] | null>(null);
  const persistRef = useRef(persist);
  persistRef.current = persist;

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const persistNow = useCallback((items: T[]) => {
    clearTimer();
    pendingItemsRef.current = null;
    persistRef.current(items);
  }, [clearTimer]);

  const persistDebounced = useCallback((items: T[]) => {
    clearTimer();
    pendingItemsRef.current = items;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const pendingItems = pendingItemsRef.current;
      pendingItemsRef.current = null;
      if (pendingItems) {
        persistRef.current(pendingItems);
      }
    }, debounceMs);
  }, [clearTimer, debounceMs]);

  useEffect(() => {
    return () => {
      clearTimer();
      const pendingItems = pendingItemsRef.current;
      pendingItemsRef.current = null;
      if (pendingItems) {
        persistRef.current(pendingItems);
      }
    };
  }, [clearTimer]);

  return {
    persistNow,
    persistDebounced
  };
};
