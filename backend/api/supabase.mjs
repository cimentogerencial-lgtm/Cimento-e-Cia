// O PostgREST recebe o JWT do próprio usuário. As RPCs continuam sujeitas a RLS.
export function createGateway(config, bearer, fetcher) {
  async function send(path, method, body, signal) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(30000);
    const response = await fetcher(config.url + path, {
      method,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        apikey: config.publishableKey,
        Authorization: bearer.header,
        "Content-Type": "application/json",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const raw = await response.text();
    let value;
    try {
      value = raw.trim() ? JSON.parse(raw) : null;
    } catch {
      if (response.ok) throw new Error("Resposta inválida do Supabase.");
    }
    if (!response.ok) {
      const error = new Error("Não foi possível concluir a operação. Confira os dados e as permissões.");
      error.status = response.status;
      if (typeof value?.code === "string") {
        error.code = value.code;
        if (/^[0-9A-Z]{5}$/.test(value.code)) error.sqlState = value.code;
      }
      throw error;
    }
    return value;
  }
  return {
    user: () => send("/auth/v1/user", "GET"),
    rpc: (name, body = {}, signal) => send("/rest/v1/rpc/" + name, "POST", body, signal),
  };
}
