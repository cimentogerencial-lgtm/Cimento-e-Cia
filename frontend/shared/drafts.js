// Cada página grava em sua própria chave: outra aba não pode apagar seu rascunho.
export function createDraftStore(storage, tabStorage, writerId, legacyStorage) {
  const prefix = (userId) => `cimentoSupabaseDraft:${userId}`;
  const ownedKey = (userId) => `${prefix(userId)}:writer:${writerId}`;
  const pointerKey = (userId) => `${prefix(userId)}:pointer`;
  return {
    read(userId) {
      let previousKey;
      try {
        previousKey = tabStorage.getItem(pointerKey(userId));
      } catch {
        /* Sem sessão local. */
      }
      if (previousKey === "cleared") return null;
      // Compatibilidade com rascunhos anteriores à separação por página.
      return JSON.parse(
        storage.getItem(previousKey || prefix(userId)) ??
          legacyStorage?.getItem(previousKey || prefix(userId)) ??
          "null",
      );
    },
    write(userId, draft) {
      const key = ownedKey(userId);
      storage.setItem(key, JSON.stringify(draft));
      try {
        tabStorage.setItem(pointerKey(userId), key);
      } catch {
        /* Cópia permanece preservada. */
      }
    },
    clear(userId) {
      storage.removeItem(ownedKey(userId));
      try {
        if (tabStorage.getItem(pointerKey(userId)) === ownedKey(userId))
          tabStorage.setItem(pointerKey(userId), "cleared");
      } catch {
        /* A confirmação remota independe do cache. */
      }
    },
    archive(userId, draft) {
      storage.setItem(`${ownedKey(userId)}:review:${Date.now()}`, JSON.stringify(draft));
      this.clear(userId);
      try {
        tabStorage.setItem(pointerKey(userId), "cleared");
      } catch {
        /* Cópia de revisão permanece preservada. */
      }
    },
  };
}
