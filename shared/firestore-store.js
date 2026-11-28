const chunkSize = 120000;
const serverSource = { source: "server" };

export function createFirestoreStore(
  firebase,
  documentPath = "empresas/cimento-e-cia",
) {
  const db = firebase.firestore();
  try {
    db.settings({ ignoreUndefinedProperties: true });
  } catch (_error) {
    // Settings can only be applied once per page load.
  }

  const segments = documentPath.split("/").filter(Boolean);
  if (segments.length < 2 || segments.length % 2 !== 0) {
    throw new Error("documentPath invalido no firebase-config.js");
  }
  const documentId = segments[segments.length - 1];
  const collection = db.collection(segments.slice(0, -1).join("/"));
  const manifest = collection.doc(documentId);
  let chunkCount = 0;
  let chunkPrefix = "";
  let revision = "";

  function chunkDocument(index, prefix) {
    const base = prefix || `${documentId}-chunk`;
    return collection.doc(`${base}-${String(index).padStart(4, "0")}`);
  }

  async function readSnapshot(snapshot, attempt = 0) {
    if (!snapshot.exists) return { exists: false, state: null };
    const data = snapshot.data() || {};
    if (data.state) {
      chunkCount = 0;
      chunkPrefix = "";
      revision = data.revision || "";
      return { exists: true, state: data.state };
    }
    if (data.stateFormat !== "chunks-v1" || !Number(data.chunkCount)) {
      chunkCount = Number(data.chunkCount || 0);
      chunkPrefix = String(data.chunkPrefix || "");
      revision = data.revision || "";
      return { exists: true, state: null };
    }

    const count = Number(data.chunkCount || 0);
    const expectedRevision = String(data.revision || "");
    const expectedChunkPrefix = String(data.chunkPrefix || "");
    const chunkReads = [];
    for (let index = 0; index < count; index += 1) {
      chunkReads.push(
        chunkDocument(index, expectedChunkPrefix).get(serverSource),
      );
    }
    const chunkSnapshots = await Promise.all(chunkReads);
    const chunksAreComplete = chunkSnapshots.every((chunkSnapshot, index) => {
      const chunkData = chunkSnapshot.data() || {};
      return (
        chunkSnapshot.exists &&
        Number(chunkData.index) === index &&
        String(chunkData.revision || "") === expectedRevision &&
        typeof chunkData.text === "string"
      );
    });
    const stateJson = chunkSnapshots
      .map((chunkSnapshot) => chunkSnapshot.data()?.text || "")
      .join("");
    const sizeMatches =
      !Number(data.stateSize) || stateJson.length === Number(data.stateSize);

    try {
      if (!chunksAreComplete || !sizeMatches) {
        throw new Error(
          "Blocos do Firebase pertencem a versoes diferentes. Tente novamente.",
        );
      }
      const state = stateJson ? JSON.parse(stateJson) : null;
      chunkCount = count;
      chunkPrefix = expectedChunkPrefix;
      revision = expectedRevision;
      return { exists: true, state };
    } catch (error) {
      if (attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 180 * (attempt + 1)));
      return readSnapshot(await manifest.get(serverSource), attempt + 1);
    }
  }

  async function read() {
    return readSnapshot(await manifest.get(serverSource));
  }

  async function write(state, extra = {}) {
    const stateJson = JSON.stringify(state);
    const chunks = [];
    for (let index = 0; index < stateJson.length; index += chunkSize) {
      chunks.push(stateJson.slice(index, index + chunkSize));
    }
    const nextRevision = `${Date.now()}-${chunks.length}-${stateJson.length}-${Math.random().toString(36).slice(2, 10)}`;
    const nextChunkPrefix = `${documentId}-revision-${nextRevision}-chunk`;
    const batch = db.batch();
    chunks.forEach((text, index) => {
      batch.set(chunkDocument(index, nextChunkPrefix), {
        index,
        text,
        revision: nextRevision,
        updatedAt: new Date().toISOString(),
      });
    });
    for (let index = 0; index < chunkCount; index += 1) {
      batch.delete(chunkDocument(index, chunkPrefix));
    }
    const deleteOldInlineState = firebase.firestore.FieldValue?.delete;
    batch.set(
      manifest,
      {
        ...extra,
        updatedAt: new Date().toISOString(),
        stateFormat: "chunks-v1",
        chunkCount: chunks.length,
        chunkPrefix: nextChunkPrefix,
        stateSize: stateJson.length,
        revision: nextRevision,
        ...(deleteOldInlineState ? { state: deleteOldInlineState() } : {}),
      },
      { merge: true },
    );
    await batch.commit();
    chunkCount = chunks.length;
    chunkPrefix = nextChunkPrefix;
    revision = nextRevision;
  }

  function subscribe({ onState, onError, isPaused }) {
    return manifest.onSnapshot(async (snapshot) => {
      if (!snapshot.exists || isPaused()) return;
      const snapshotRevision = snapshot.data()?.revision;
      if (snapshotRevision && snapshotRevision === revision) return;
      const result = await readSnapshot(snapshot);
      if (result.state) onState(result.state);
    }, onError);
  }

  return { read, write, subscribe };
}
