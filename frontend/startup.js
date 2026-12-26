function loadApplication() {
  const message = document.querySelector("#startup-message");

  if (window.location.protocol === "file:") {
    message.textContent = "Para abrir esta versão, inicie o servidor local.";
    document.querySelector("#local-instructions").hidden = false;
    return;
  }

  const scripts = document.querySelector("#app-scripts");
  for (const source of scripts.content.querySelectorAll("script[src]")) {
    const script = document.createElement("script");
    script.src = source.getAttribute("src");
    script.async = false;

    if (source.type === "module") {
      script.type = "module";
      script.addEventListener("error", () => {
        message.textContent =
          "Erro ao carregar o sistema. Atualize a página ou chame o suporte.";
      });
    }

    document.body.append(script);
  }
}

loadApplication();
