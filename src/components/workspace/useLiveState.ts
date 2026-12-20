"use client";

import { useEffect, useRef, useState } from "react";
import { canon } from "@/lib/tactic-meta";

export { canon };

export interface LiveScopeMeta {
  version?: number;
  writer?: string;
  clientId?: string;
}

export interface LiveSyncState {
  baseVersion: number;
  conflict: boolean;
}

/**
 * useState that stays live-synced with a server value (for collaborative editing).
 *
 * The local copy is adopted only when it has not diverged from the server
 * state it was based on. With optional scoped-version metadata, own writes
 * advance the base even when typing continued during the serialized save;
 * remote writes never advance a dirty scope's base, so a later save is a real
 * 409 rather than a silent overwrite.
 */
export function useLiveState<T>(
  serverValue: T,
  meta?: LiveScopeMeta
): [T, React.Dispatch<React.SetStateAction<T>>, LiveSyncState] {
  const [local, setLocal] = useState<T>(serverValue);
  /** Fingerprint of the server value the local copy descends from */
  const baseFp = useRef(canon(serverValue));
  const syncRef = useRef<LiveSyncState>({ baseVersion: meta?.version || 0, conflict: false });
  const [syncState, setSyncState] = useState<LiveSyncState>({ baseVersion: meta?.version || 0, conflict: false });
  /** Mirror of latest local state — updated in an effect, never during render */
  const localRef = useRef(local);
  useEffect(() => {
    localRef.current = local;
  }, [local]);

  const publishSync = () => {
    const cur = syncRef.current;
    setSyncState((old) =>
      old.baseVersion === cur.baseVersion && old.conflict === cur.conflict ? old : { ...cur }
    );
  };

  const hasMeta = !!meta;
  const metaVersion = meta?.version || 0;
  const metaWriter = meta?.writer || "";
  const metaClientId = meta?.clientId || "";

  useEffect(() => {
    const incFp = canon(serverValue);

    if (!hasMeta) {
      if (incFp === baseFp.current) return; // server unchanged (incl. echo of own save)
      const dirty = canon(localRef.current) !== baseFp.current;
      baseFp.current = incFp;
      if (!dirty) setLocal(serverValue);
      return;
    }

    const sync = syncRef.current;
    const localFp = canon(localRef.current);
    const dirty = localFp !== baseFp.current;

    // Own writes are serialized in the workspace queue. Even when the user has
    // typed further characters in-flight, this echo is an ancestor of the local
    // state and must advance the base version for the next CAS write.
    if (metaWriter && metaWriter === metaClientId) {
      if (metaVersion >= sync.baseVersion) {
        sync.baseVersion = metaVersion;
        sync.conflict = false;
        baseFp.current = incFp;
        publishSync();
        if (!dirty && localFp !== incFp) setLocal(serverValue);
      }
      return;
    }

    // Same content with a newer version is safe metadata advancement.
    if (incFp === baseFp.current) {
      if (metaVersion > sync.baseVersion) sync.baseVersion = metaVersion;
      publishSync();
      return;
    }

    if (localFp === incFp) {
      // Two editors made the same change independently. Content equality is a
      // clean merge even though both diverged from the older base.
      baseFp.current = incFp;
      sync.baseVersion = metaVersion;
      sync.conflict = false;
      publishSync();
      setLocal(serverValue);
    } else if (!dirty) {
      baseFp.current = incFp;
      sync.baseVersion = metaVersion;
      sync.conflict = false;
      publishSync();
      setLocal(serverValue);
    } else {
      // Preserve both content and lineage. Updating the base here would turn a
      // genuine same-scope conflict into permission to overwrite the remote edit.
      sync.conflict = true;
      publishSync();
    }
  }, [serverValue, hasMeta, metaVersion, metaWriter, metaClientId]);

  return [local, setLocal, syncState];
}
