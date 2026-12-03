interface AbortListenerScope {
  owners: number;
  subscriptions: Set<() => void>;
  detach: () => void;
}

const scopes = new WeakMap<AbortSignal, AbortListenerScope>();

function detachIfUnused(scope: AbortListenerScope): void {
  if (scope.owners === 0 && scope.subscriptions.size === 0) scope.detach();
}

/** Opt a private signal into shared listening; active subscriptions survive early disposal. */
export function createAbortListenerScope(signal: AbortSignal): () => void {
  if (signal.aborted) return () => {};
  let scope = scopes.get(signal);
  if (!scope) {
    const created: AbortListenerScope = {
      owners: 0,
      subscriptions: new Set(),
      detach: () => signal.removeEventListener('abort', dispatch),
    };
    const dispatch = () => {
      created.detach();
      for (const subscription of [...created.subscriptions]) {
        if (!created.subscriptions.delete(subscription)) continue;
        try {
          subscription();
        } catch (error) {
          // Match native event dispatch: a failed listener must not prevent other cancellations.
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    };
    signal.addEventListener('abort', dispatch, { once: true });
    scopes.set(signal, created);
    scope = created;
  }
  const active = scope;
  active.owners++;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    active.owners--;
    if (active.owners === 0 && scopes.get(signal) === active) scopes.delete(signal);
    detachIfUnused(active);
  };
}

/** Subscribe independently; signals without an explicit scope retain native listening. */
export function subscribeAbort(signal: AbortSignal, callback: () => void): () => void {
  if (signal.aborted) {
    callback();
    return () => {};
  }
  const listener = () => callback();
  const scope = scopes.get(signal);
  if (scope) {
    scope.subscriptions.add(listener);
    return () => {
      scope.subscriptions.delete(listener);
      detachIfUnused(scope);
    };
  }
  signal.addEventListener('abort', listener, { once: true });
  return () => signal.removeEventListener('abort', listener);
}
