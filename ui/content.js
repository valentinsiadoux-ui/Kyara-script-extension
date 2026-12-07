/*
 * Interface : un menu flottant déplaçable et un panneau en trois étapes
 *   1. réglages  ->  2. aperçu (Confirmer / Modifier / Annuler)  ->  3. exécution (journal, Arrêter)
 */
(() => {
  const K = globalThis.KyaraExt;
  if (!K || window.top !== window || document.getElementById("kx-bar-host")) return;

  const MAX_LOGS = 500;
  const CATEGORIES = ["Marché", "Échanges", "Comptoir", "Collection"];
  const STEP_LABELS = {
    params: "1 · Réglages",
    loading: "2 · Aperçu",
    preview: "2 · Aperçu",
    running: "3 · Exécution",
    done: "3 · Terminé",
  };

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key.startsWith("on")) el.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key === "class") el.className = value;
      else if (key in el && typeof value !== "string") el[key] = value;
      else el.setAttribute(key, value === true ? "" : value);
    }
    el.append(...children.flat().filter((c) => c != null && c !== false));
    return el;
  }

  // ---------- Réglages mémorisés ----------
  const storage = globalThis.chrome?.storage?.local;
  const defaultsOf = (script) => Object.fromEntries(script.params.map((p) => [p.key, structuredClone(p.default)]));
  async function loadValues(script) {
    try {
      const key = `params:${script.id}`;
      let saved = (await storage?.get(key))?.[key];
      // Réglages d'un ancien script fusionné dans celui-ci : repris une fois, ajoutés aux réglages actuels.
      for (const [oldId, map] of Object.entries(script.legacy ?? {})) {
        const oldKey = `params:${oldId}`,
          doneKey = `migrated:${oldId}`;
        const got = await storage?.get([oldKey, doneKey]);
        if (!got?.[oldKey] || got[doneKey]) continue;
        saved = { ...saved, ...map(got[oldKey]) };
        storage?.set({ [key]: saved, [doneKey]: true });
      }
      return { ...defaultsOf(script), ...saved };
    } catch {
      return defaultsOf(script);
    }
  }
  function saveValues(script, values) {
    try {
      storage?.set({ [`params:${script.id}`]: values });
    } catch {
      /* stockage indisponible : réglages non mémorisés */
    }
  }
  async function loadPresets(script) {
    try {
      const key = `presets:${script.id}`;
      return (await storage?.get(key))?.[key] ?? {};
    } catch {
      return {};
    }
  }
  function savePresets(script, presets) {
    try {
      storage?.set({ [`presets:${script.id}`]: presets });
    } catch {
      /* stockage indisponible */
    }
  }
  // Préférences du menu : position du bouton, bouton réduit.
  async function loadUi() {
    try {
      return (await storage?.get("ui"))?.ui ?? {};
    } catch {
      return {};
    }
  }
  function saveUi(ui) {
    try {
      storage?.set({ ui });
    } catch {
      /* stockage indisponible */
    }
  }

  // ---------- État de chaque script ----------
  // phase : params | loading | preview | running | done
  const sessions = new Map(
    K.scripts.map((s) => [
      s.id,
      {
        phase: "params",
        values: defaultsOf(s),
        controller: null,
        preview: null,
        excluded: new Set(),
        logs: [],
        statusText: "",
        error: null,
        // Fin du dernier lancement : "done" | "error", affichée sur le menu tant qu'elle n'a pas été vue.
        outcome: null,
        seen: true,
        presets: {},
        preset: "",
      },
    ]),
  );
  for (const s of K.scripts)
    Promise.all([loadValues(s), loadPresets(s)]).then(([v, presets]) => {
      Object.assign(sessions.get(s.id), { values: v, presets });
      if (current === s.id && sessions.get(s.id).phase === "params") render();
    });
  const scriptOf = (id) => K.scripts.find((s) => s.id === id);
  let current = null;

  // ---------- Menu flottant ----------
  const barHost = h("div", { id: "kx-bar-host", class: "kx-bar-host" });
  const barRoot = barHost.attachShadow({ mode: "open" });
  const trigger = h(
    "button",
    {
      type: "button",
      class: "trigger",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      "aria-controls": "kx-menu",
      title: "Scripts Kyara — glisser pour déplacer",
      onClick: (e) => {
        if (e.detail && suppressClick) return;
        if (detached) return detached.focus();
        toggleMenu();
      },
      onPointerDown: (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        suppressClick = false;
        const { left, top } = trigger.getBoundingClientRect();
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left, top, moved: false };
        trigger.setPointerCapture(e.pointerId);
      },
      onPointerMove: (e) => {
        if (!drag || drag.id !== e.pointerId) return;
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 5) return;
        drag.moved = true;
        placeTrigger(drag.left + dx, drag.top + dy);
      },
      onPointerUp: finishDrag,
      onPointerCancel: finishDrag,
      onLostPointerCapture: finishDrag,
    },
    h("span", { class: "logo", "aria-hidden": "true" }, "K"),
    h("span", { class: "lbl" }, "Scripts"),
    h("span", { class: "chev", "aria-hidden": "true" }, "▾"),
  );
  const detachButton = h("button", {
    type: "button", role: "menuitem", title: "Détacher le menu", onClick: toggleDetached,
  },
    h("span", { class: "ic", "aria-hidden": "true" }, "↗"),
    h("span", { class: "txt" }, "Détacher le menu"),
  );
  const menu = h(
    "div",
    {
      class: "menu",
      id: "kx-menu",
      role: "menu",
      "aria-label": "Scripts Kyara",
      hidden: true,
    },
    h("div", { class: "menu-body", role: "presentation" },
    [...new Set([...CATEGORIES, ...K.scripts.map((s) => s.category ?? "Autres")])]
      .map((cat) => [cat, K.scripts.filter((s) => (s.category ?? "Autres") === cat)])
      .filter(([, scripts]) => scripts.length)
      .map(([cat, scripts]) =>
        h(
          "div",
          { class: "sec", role: "group", "aria-label": cat },
          h("div", { class: "sec-hd", "aria-hidden": "true" }, cat),
          scripts.map((s) =>
            h(
              "button",
              {
                type: "button",
                role: "menuitem",
                "data-id": s.id,
                "aria-haspopup": "dialog",
                "aria-label": s.name,
                title: `${s.name} — ${s.description}`,
                onClick: () => {
                  toggleMenu(false);
                  open(s.id);
                },
              },
              h("span", { class: "ic", "aria-hidden": "true" }, s.icon),
              h("span", { class: "txt" }, h("b", {}, s.name), h("small", {}, s.short ?? s.description)),
            ),
          ),
        ),
      )),
    h(
      "div",
      { class: "menu-tools", role: "group", "aria-label": "Options du menu" },
      detachButton,
      h(
        "button",
        {
          type: "button",
          role: "menuitem",
          class: "collapse",
          title: "Réduire le bouton",
          onClick: () => {
            ui.collapsed = !ui.collapsed;
            saveUi(ui);
            applyUi();
            toggleMenu(false);
          },
        },
        h("span", { class: "ic", "aria-hidden": "true" }, "⇲"),
        h("span", { class: "txt" }, "Réduire le bouton"),
      ),
    ),
  );
  const menuBody = menu.querySelector(".menu-body");
  const collapseButton = menu.querySelector(".collapse");
  barRoot.append(h("style", {}, K.styles), trigger, menu);

  function toggleMenu(force = menu.hidden) {
    menu.hidden = !force;
    trigger.setAttribute("aria-expanded", String(force && !detached));
    if (force) {
      position();
      menu.querySelector("button")?.focus({ preventScroll: true });
    }
  }
  // Clic ailleurs ou Échap : le menu se referme.
  document.addEventListener("pointerdown", (e) => {
    if (!detached && !menu.hidden && !e.composedPath().includes(barHost)) toggleMenu(false);
  });
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll(detached ? "button:not(.collapse)" : "button")];
    const i = items.indexOf(menu.getRootNode().activeElement);
    if (e.key === "Escape") {
      if (detached) return reattach();
      toggleMenu(false);
      trigger.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      items[(i + 1) % items.length].focus();
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length].focus();
    }
  });

  // Point vert : en cours ; rouge : erreur non vue ; coche : terminé, non vu.
  function badgeOf(session) {
    if (session.phase === "running") return ["run", "En cours"];
    if (!session.seen && session.outcome === "error") return ["err", "Terminé avec une erreur"];
    if (!session.seen && session.outcome === "done") return ["ok", "Terminé"];
    return null;
  }
  function updateBar() {
    const badges = [];
    for (const btn of menu.querySelectorAll("button[data-id]")) {
      const badge = badgeOf(sessions.get(btn.dataset.id));
      btn.querySelector(".dot")?.remove();
      if (badge) {
        badges.push(badge[0]);
        btn.append(h("span", { class: `dot ${badge[0]}`, title: badge[1] }));
      }
    }
    trigger.querySelector(".dot")?.remove();
    const top = ["run", "err", "ok"].find((b) => badges.includes(b));
    if (top)
      trigger.append(
        h("span", {
          class: `dot ${top}`,
          title: { run: "Un script est en cours", err: "Un script a rencontré une erreur", ok: "Un script a terminé" }[top],
        }),
      );
  }

  // ---------- Position du bouton ----------
  let drag = null;
  let suppressClick = false;
  let ui = {};
  function clamp(value, max, margin = 8) {
    return Math.min(Math.max(margin, value), Math.max(0, max - margin));
  }
  function placeTrigger(left, top) {
    const { width, height } = trigger.getBoundingClientRect();
    barHost.style.top = `${clamp(top, innerHeight - height)}px`;
    if (Number.isFinite(left)) {
      barHost.style.right = "auto";
      barHost.style.left = `${clamp(left, innerWidth - width)}px`;
    }
    position();
  }
  function finishDrag(e) {
    if (drag?.id !== e.pointerId) return;
    suppressClick = drag.moved;
    drag = null;
    if (!suppressClick) return;
    ui.left = parseFloat(barHost.style.left);
    ui.top = parseFloat(barHost.style.top);
    saveUi(ui);
  }
  function applyUi() {
    trigger.classList.toggle("mini", !!ui.collapsed);
    const action = ui.collapsed ? "Agrandir le bouton" : "Réduire le bouton";
    collapseButton.title = action;
    collapseButton.setAttribute("aria-label", action);
    collapseButton.lastChild.textContent = action;
    placeTrigger(ui.left, Number.isFinite(ui.top) ? ui.top : 76);
  }
  loadUi().then((saved) => {
    if (!drag && !suppressClick) {
      ui = { ...saved, ...ui };
      applyUi();
    }
  });
  addEventListener("resize", () => {
    if (drag?.moved) placeTrigger(parseFloat(barHost.style.left), parseFloat(barHost.style.top));
    else applyUi();
  });

  let scheduled = false;
  // Le site (SvelteKit) peut réécrire le body : on se remet en place si on a été retiré.
  function placeBar() {
    scheduled = false;
    if (!barHost.isConnected) document.body.append(barHost);
    if (!popHost.isConnected) document.body.append(popHost);
  }

  // ---------- Popover ----------
  const popHost = h("div", { id: "kx-pop-host" });
  const popRoot = popHost.attachShadow({ mode: "open" });
  const pop = h("div", {
    class: "pop",
    popover: "manual",
    role: "dialog",
    "aria-labelledby": "kx-title",
  });
  popRoot.append(h("style", {}, K.styles), pop);
  document.body.append(popHost);
  const hasPopoverApi = typeof pop.showPopover === "function";
  let detached = null;

  function toggleDetached() {
    if (detached) return reattach();
    let popup;
    try {
      popup = window.open("about:blank", "_blank", "popup,width=760,height=740");
      if (!popup) throw new Error();
      const doc = popup.document;
      doc.title = "Scripts Kyara";
      doc.documentElement.lang = "fr";
      doc.body.style.cssText = "margin:0; background:#17171f";
      const base = doc.createElement("base");
      base.href = location.origin + "/";
      base.target = "_blank";
      doc.head.append(base);
      const host = doc.createElement("div");
      host.className = "kx-detached";
      const root = host.attachShadow({ mode: "open" });
      const style = doc.createElement("style");
      style.textContent = K.styles;
      root.append(style);
      doc.body.append(host);
      if (hasPopoverApi && pop.matches(":popover-open")) pop.hidePopover();
      detached = popup;
      root.append(menu, pop);
      for (const panel of [menu, pop]) {
        Object.assign(panel.style, { left: "", top: "", bottom: "" });
        panel.style.removeProperty("--panel-height");
      }
      detachButton.title = detachButton.lastChild.textContent = "Rattacher le menu";
      popup.addEventListener("resize", updateMenuLayout);
      popup.addEventListener("pagehide", () => {
        if (detached === popup) reattach(false);
      }, { once: true });
      toggleMenu(!isOpen());
    } catch {
      if (detached) reattach();
      else popup?.close();
      detachButton.title = detachButton.lastChild.textContent = "Fenêtre bloquée · Réessayer";
    }
  }

  function reattach(closeWindow = true) {
    const popup = detached;
    detached = null;
    barRoot.append(menu);
    popRoot.append(pop);
    if (closeWindow) popup.close();
    detachButton.title = detachButton.lastChild.textContent = "Détacher le menu";
    if (isOpen() && hasPopoverApi) pop.showPopover();
    toggleMenu(!isOpen());
    position();
  }
  addEventListener("pagehide", () => detached?.close());

  const isOpen = () => pop.classList.contains("open");
  function open(id) {
    current = id;
    sessions.get(id).seen = true;
    if (!popHost.isConnected) document.body.append(popHost);
    render();
    if (!isOpen()) {
      pop.classList.add("open");
      if (hasPopoverApi && !detached) pop.showPopover();
    }
    position();
    updateBar();
    pop.querySelector("input, select, .btn.primary")?.focus();
    if (id === "albums-a-remplir" && sessions.get(id).phase === "params") startPreview(scriptOf(id), sessions.get(id));
  }
  function close() {
    const s = sessions.get(current);
    // Fermer pendant le calcul de l'aperçu l'annule ; une exécution continue en arrière-plan.
    if (s?.phase === "loading") {
      s.controller.abort();
      s.phase = "params";
    }
    if (s?.phase === "preview") {
      s.phase = "params";
      s.preview = null;
    }
    pop.classList.remove("open");
    if (hasPopoverApi && pop.matches(":popover-open")) pop.hidePopover();
    updateBar();
    if (detached) toggleMenu(true);
    else trigger.focus();
  }

  function position() {
    if (detached) return;
    const r = trigger.getBoundingClientRect();
    const below = innerHeight - r.bottom - 16;
    const above = r.top - 16;
    for (const panel of [menu.hidden ? null : menu, isOpen() ? pop : null]) {
      if (!panel) continue;
      const menuHeight = menuBody.scrollHeight + menu.offsetHeight - menuBody.clientHeight;
      const up = above > below && (panel === pop || below < menuHeight);
      const width = panel.getBoundingClientRect().width;
      panel.style.setProperty("--panel-height", `${Math.max(0, up ? above : below)}px`);
      Object.assign(panel.style, {
        left: `${clamp(r.right - width, innerWidth - width)}px`,
        top: up ? "auto" : `${r.bottom + 8}px`,
        bottom: up ? `${innerHeight - r.top + 8}px` : "auto",
      });
    }
  }
  function updateMenuLayout() {
    const requestedHeight = parseFloat(menu.style.height);
    const availableHeight = parseFloat(menu.style.getPropertyValue("--panel-height"));
    const height = detached
      ? detached.innerHeight - 16
      : Math.min(requestedHeight || Infinity, Number.isFinite(availableHeight) ? availableHeight : Infinity);
    menu.classList.toggle("horizontal-compact", height <= 230);
    menu.classList.toggle("icons-only", height <= 135);
  }
  const panelResize = new ResizeObserver((entries) => {
    updateMenuLayout();
    if (detached) return;
    for (const { target } of entries) {
      const { left, right, width } = target.getBoundingClientRect();
      if (width && right > innerWidth - 8) target.style.left = `${clamp(left, innerWidth - width)}px`;
    }
  });
  panelResize.observe(menu);
  panelResize.observe(pop);
  pop.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" && e.altKey) {
      e.preventDefault();
      backOf(scriptOf(current), sessions.get(current)).run();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  });
  // Recharger la page arrête les scripts en cours : on prévient.
  addEventListener("beforeunload", (e) => {
    if ([...sessions.values()].some((s) => s.phase === "running")) e.preventDefault();
  });

  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(placeBar);
  }).observe(document.body, { childList: true, subtree: true });
  placeBar();

  // Répond au diagnostic de la popup de l'extension.
  globalThis.chrome?.runtime?.onMessage?.addListener((msg, _sender, reply) => {
    if (msg !== "kx-status") return;
    reply({
      scripts: K.scripts.length,
      running: K.scripts.filter((s) => sessions.get(s.id).phase === "running").map((s) => s.name),
    });
  });

  // ---------- Rendu ----------
  // Étape précédente, à chaque étape : Réglages / Exécution -> liste des scripts ; Aperçu (ou son chargement) -> Réglages ;
  // Terminé -> nouvel aperçu, mêmes lignes cochées.
  function backOf(script, s) {
    if (script.id === "albums-a-remplir")
      return {
        label: "Liste des scripts",
        run: () => {
          close();
          toggleMenu(true);
        },
      };
    if (s.phase === "loading")
      return {
        label: "Réglages",
        run: () => {
          s.controller.abort();
          s.phase = "params";
          render();
        },
      };
    if (s.phase === "preview")
      return {
        label: "Réglages",
        run: () => {
          s.phase = "params";
          render();
        },
      };
    if (s.phase === "done" && script.skipPreview)
      return {
        label: "Réglages",
        run: () => {
          s.phase = "params";
          render();
        },
      };
    // L'aperçu est relu : ce qui vient d'être publié n'y figure plus, rien n'est relancé deux fois.
    if (s.phase === "done") return { label: "Aperçu (relu)", run: () => startPreview(script, s) };
    // Réglages ou exécution en cours : retour à la liste des scripts ; un script lancé continue en arrière-plan.
    return {
      label: s.phase === "running" ? "Liste des scripts (le script continue)" : "Liste des scripts",
      run: () => {
        close();
        toggleMenu(true);
      },
    };
  }

  function render() {
    const script = scriptOf(current);
    const s = sessions.get(current);
    const view = {
      params: viewParams,
      loading: viewLoading,
      preview: viewPreview,
      running: viewRun,
      done: viewRun,
    }[s.phase];
    const { body, footer } = view(script, s);
    // Aperçu avec beaucoup de colonnes : popover élargi.
    pop.classList.toggle("wide", s.phase === "preview" && s.preview?.columns.length > 6);
    if (isOpen()) requestAnimationFrame(position);
    const back = backOf(script, s);
    pop.replaceChildren(
      h(
        "div",
        { class: "hd" },
        h(
          "button",
          {
            class: "back",
            type: "button",
            "aria-label": `Retour : ${back.label}`,
            title: `Retour : ${back.label} (Alt + ←)`,
            onClick: back.run,
          },
          "←",
        ),
        h("span", { class: "ic", "aria-hidden": "true" }, script.icon),
        h("div", {}, h("h2", { id: "kx-title" }, script.name), h("p", {}, script.description)),
        h("span", { class: "step" }, script.skipPreview ? { params: "Réglages", running: "Exécution", done: "Terminé" }[s.phase] : STEP_LABELS[s.phase]),
        h(
          "button",
          {
            class: "x",
            type: "button",
            "aria-label": "Fermer",
            onClick: close,
          },
          "✕",
        ),
      ),
      body,
      h("div", { class: "ft" }, footer),
    );
  }
  const rerender = (id) => {
    if (current === id && isOpen()) render();
    updateBar();
  };

  // Bouton coloré d'une rareté (sélecteurs de raretés).
  const rarButton = (r, props = {}) =>
    h(
      "button",
      {
        type: "button",
        class: "rar-button",
        title: K.LABELS[r],
        "aria-label": K.LABELS[r],
        style: `--rc:${K.COLORS[r]}`,
        ...props,
      },
      h("span", { class: "rar-glyph", "aria-hidden": "true" }, r),
    );

  // Plusieurs raretés : clic ou glisser sur une plage, bouton Toutes.
  function raritySet(p, value) {
    const order = K.RARITIES_ASC;
    const inputs = Object.fromEntries(
      order.map((r) => [
        r,
        h("input", {
          type: "checkbox",
          name: `${p.key}.${r}`,
          checked: (value ?? []).includes(r),
          hidden: true,
        }),
      ]),
    );
    const caption = h("span", { class: "rar-caption", "aria-live": "polite" });
    const notify = () => {
      refresh();
      inputs.C.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const refresh = () => {
      const selected = order.filter((r) => inputs[r].checked);
      all.setAttribute("aria-pressed", String(selected.length === order.length));
      buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(inputs[order[i]].checked)));
      caption.textContent = selected.length === order.length ? "Toutes" : selected.length ? selected.map((r) => K.LABELS[r]).join(" · ") : "Aucune";
    };
    const all = h(
      "button",
      {
        type: "button",
        class: "rar-button all",
        title: "Toutes les raretés",
        onClick: () => {
          const checked = !order.every((r) => inputs[r].checked);
          order.forEach((r) => (inputs[r].checked = checked));
          notify();
        },
      },
      h("span", { class: "rar-glyph", "aria-hidden": "true" }, "✦"),
      "Toutes",
    );
    let drag = null;
    const applyRange = (index) => {
      const low = Math.min(drag.start, index),
        high = Math.max(drag.start, index);
      order.forEach((r, i) => {
        inputs[r].checked = i >= low && i <= high ? drag.checked : drag.initial[i];
      });
      notify();
    };
    const buttons = order.map((r, index) =>
      rarButton(r, {
        onPointerDown: (e) => {
          if (e.button !== 0 || e.isPrimary === false) return;
          drag = {
            id: e.pointerId,
            start: index,
            checked: !inputs[r].checked,
            initial: order.map((r) => inputs[r].checked),
          };
          bar.setPointerCapture(e.pointerId);
          applyRange(index);
        },
        onClick: (e) => {
          // Les clics souris/tactiles ont déjà été traités par pointerdown.
          if (e?.detail > 0) return;
          inputs[r].checked = !inputs[r].checked;
          notify();
        },
      }),
    );
    const finish = (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      drag = null;
      if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId);
    };
    const bar = h(
      "div",
      {
        class: "rar-bar",
        role: "group",
        "aria-label": "Raretés — cliquer ou glisser pour sélectionner",
        onPointerMove: (e) => {
          if (!drag || drag.id !== e.pointerId) return;
          const index = buttons.findIndex((b) => {
            const rect = b.getBoundingClientRect();
            return e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
          });
          if (index >= 0) applyRange(index);
        },
        onPointerUp: finish,
        onPointerCancel: (e) => {
          if (!drag || drag.id !== e.pointerId) return;
          order.forEach((r, i) => (inputs[r].checked = drag.initial[i]));
          notify();
          finish(e);
        },
        onLostPointerCapture: () => {
          drag = null;
        },
      },
      all,
      buttons,
    );
    refresh();
    return h("div", { class: "rar-sheet" }, Object.values(inputs), bar, caption);
  }

  // Rareté maximale : un clic choisit la plus haute rareté admise, toutes celles en dessous suivent.
  function rarityMax(p, value) {
    const order = K.RARITIES_ASC;
    const input = h("input", {
      type: "hidden",
      name: p.key,
      value: order.includes(value) ? value : p.default,
    });
    const caption = h("span", { class: "rar-caption", "aria-live": "polite" });
    const refresh = () => {
      const max = order.indexOf(input.value);
      buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i <= max)));
      caption.textContent = input.value === "M" ? "Toutes les raretés" : `Jusqu'à ${K.LABELS[input.value]} (${order.slice(0, max + 1).join(" ")})`;
    };
    const buttons = order.map((r) =>
      rarButton(r, {
        title: `Jusqu'à ${K.LABELS[r]}`,
        onClick: () => {
          input.value = r;
          refresh();
          input.dispatchEvent(new Event("change", { bubbles: true }));
        },
      }),
    );
    refresh();
    return h("div", { class: "rar-sheet" }, input, h("div", { class: "rar-bar max", role: "group", "aria-label": p.label }, buttons), caption);
  }

  // 1. Réglages
  function field(p, value) {
    const help = p.help ? h("small", {}, p.help) : null;
    if (p.type === "boolean") {
      return h(
        "label",
        { class: "field check" },
        h("input", { type: "checkbox", name: p.key, checked: !!value }),
        h("span", {}, p.label, help ? h("br") : null, help),
      );
    }
    let control;
    if (p.type === "select") {
      control = h(
        "select",
        { name: p.key },
        p.options.map(([v, label]) => h("option", { value: v, selected: v === value }, label)),
      );
    } else if (p.type === "modeToggle") {
      // Sélecteur segmenté : une seule option active, indicateur animé.
      const options = p.options;
      const input = h("input", {
        type: "hidden",
        name: p.key,
        value: options.some(([v]) => v === value) ? value : p.default,
      });
      const group = h("div", {
        class: "mode-toggle",
        role: "group",
        "aria-label": p.label,
      });
      const place = () => {
        const i = options.findIndex(([v]) => v === input.value);
        group.style.setProperty("--n", options.length);
        group.style.setProperty("--i", Math.max(0, i));
        buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(j === i)));
      };
      const buttons = options.map(([v, label]) =>
        h(
          "button",
          {
            type: "button",
            class: "mode-option",
            onClick: () => {
              input.value = v;
              place();
              input.dispatchEvent(new Event("change", { bubbles: true }));
            },
          },
          label,
        ),
      );
      group.append(input, ...buttons);
      place();
      control = group;
    } else if (p.type === "choice") {
      // Rangée de boutons radio : une seule option active.
      control = h(
        "div",
        { class: "choice-group", role: "radiogroup", "aria-label": p.label },
        p.options.map(([v, label]) =>
          h(
            "label",
            { class: "choice-option" },
            h("input", {
              type: "radio",
              name: p.key,
              value: v,
              checked: v === value,
            }),
            h("span", {}, label),
          ),
        ),
      );
    } else if (p.type === "raritySet") {
      control = raritySet(p, value);
    } else if (p.type === "rarityMax") {
      control = rarityMax(p, value);
    } else if (p.type === "rarityMap") {
      control = h(
        "div",
        { class: "rmap" },
        K.RARITIES_ASC.map((r) =>
          h(
            "label",
            { title: K.LABELS[r], style: `--rc:${K.COLORS[r]}` },
            h("span", { class: "rar-glyph" }, r),
            h("input", {
              type: "number",
              name: `${p.key}.${r}`,
              min: 0,
              step: "any",
              value: value?.[r] ?? "",
            }),
          ),
        ),
      );
    } else if (p.type === "number") {
      control = h("input", {
        type: "number",
        name: p.key,
        required: true,
        min: p.min,
        max: p.max,
        step: p.step ?? 1,
        value: value ?? "",
      });
    } else if (p.type === "textarea") {
      control = h("textarea", { name: p.key, rows: 3, required: !p.optional }, value ?? "");
    } else {
      control = h("input", {
        type: "text",
        name: p.key,
        required: !p.optional,
        value: value ?? "",
      });
    }
    return h(["raritySet", "rarityMax", "modeToggle", "choice"].includes(p.type) ? "div" : "label", { class: "field" }, h("span", {}, p.label), control, help);
  }

  function readForm(script, form) {
    const values = {};
    for (const p of script.params) {
      if (p.type === "boolean") values[p.key] = form.elements[p.key].checked;
      else if (p.type === "number") values[p.key] = Number(form.elements[p.key].value);
      else if (p.type === "raritySet") {
        values[p.key] = K.RARITIES.filter((r) => form.elements[p.key + "." + r].checked);
      } else if (p.type === "rarityMax") {
        values[p.key] = form.elements[p.key].value;
      } else if (p.type === "rarityMap") {
        values[p.key] = {};
        for (const r of K.RARITIES) {
          const raw = form.elements[`${p.key}.${r}`].value;
          if (raw !== "") values[p.key][r] = Number(raw);
        }
      } else values[p.key] = form.elements[p.key].value.trim();
    }
    return values;
  }

  const matches = (cond, values) => Object.entries(cond).every(([key, value]) => (Array.isArray(value) ? value.includes(values[key]) : values[key] === value));

  function viewParams(script, s) {
    const renderField = (p) => {
      const node = field(p, s.values[p.key]);
      node.setAttribute("data-param", p.key);
      if (p.title) node.title = p.title;
      return node;
    };
    // Les champs consécutifs d'un même `row` partagent une ligne.
    const renderFields = (params) => {
      const out = [];
      for (const p of params) {
        const last = out.at(-1);
        if (p.row && last?.dataset.row === p.row) last.append(renderField(p));
        else if (p.row) out.push(h("div", { class: "row", "data-row": p.row }, renderField(p)));
        else out.push(renderField(p));
      }
      return out;
    };
    const basic = script.params.filter((p) => p.group !== "advanced");
    const advanced = script.params.filter((p) => p.group === "advanced");
    const form = h(
      "form",
      {
        id: "kx-form",
        novalidate: false,
        onSubmit: (e) => {
          e.preventDefault();
          if (!form.reportValidity()) return;
          s.values = readForm(script, form);
          saveValues(script, s.values);
          if (script.skipPreview) startRun(script, s);
          else startPreview(script, s);
        },
      },
      s.error ? h("ul", { class: "warn-list" }, h("li", {}, `L'aperçu a échoué : ${s.error}`)) : null,
      h("div", { class: "grid" }, renderFields(basic)),
      advanced.length ? h("details", {}, h("summary", {}, "Réglages avancés"), h("div", { class: "grid" }, renderFields(advanced))) : null,
    );
    const syncEnabled = () => {
      const values = readForm(script, form);
      for (const p of script.params) {
        const node = form.querySelector(`[data-param="${p.key}"]`);
        const enabled = !p.enabledWhen || matches(p.enabledWhen, values);
        const inactive = !enabled && !!p.inactiveWhen && matches(p.inactiveWhen, values);
        node.hidden = !enabled && !inactive;
        node.classList.toggle("inactive", inactive);
        node.querySelectorAll("input, select, textarea, button").forEach((el) => {
          el.disabled = !enabled;
        });
      }
    };
    form.addEventListener("change", syncEnabled);
    syncEnabled();

    // Préréglages : valeurs enregistrées sous un nom, plus les valeurs par défaut.
    const applyValues = (values, preset) => {
      s.values = { ...defaultsOf(script), ...structuredClone(values) };
      s.preset = preset;
      saveValues(script, s.values);
      render();
    };
    const presetSelect = h(
      "select",
      {
        class: "preset",
        "aria-label": "Préréglages",
        onChange: (e) => {
          const name = e.target.value;
          if (name === "__defaults") applyValues(defaultsOf(script), "");
          else if (name) applyValues(s.presets[name], name);
        },
      },
      h("option", { value: "" }, "Préréglages…"),
      h("option", { value: "__defaults" }, "Valeurs par défaut"),
      Object.keys(s.presets).map((name) => h("option", { value: name, selected: name === s.preset }, name)),
    );
    const savePreset = () => {
      if (!form.reportValidity()) return;
      const name = prompt("Nom du préréglage :", s.preset || "")?.trim();
      if (!name || name === "__defaults") return;
      s.presets = { ...s.presets, [name]: readForm(script, form) };
      savePresets(script, s.presets);
      applyValues(s.presets[name], name);
    };
    const deletePreset = () => {
      if (!s.preset || !confirm(`Supprimer le préréglage « ${s.preset} » ?`)) return;
      const { [s.preset]: _, ...rest } = s.presets;
      s.presets = rest;
      s.preset = "";
      savePresets(script, s.presets);
      render();
    };
    return {
      body: h("div", { class: "bd" }, form),
      footer: [
        h(
          "div",
          { class: "presets left" },
          presetSelect,
          h("button", { class: "btn link", type: "button", onClick: savePreset }, "Enregistrer"),
          s.preset ? h("button", { class: "btn link", type: "button", onClick: deletePreset }, "Supprimer") : null,
        ),
        h("button", { class: "btn", type: "button", onClick: close }, "Annuler"),
        h("button", { class: "btn primary", type: "submit", form: "kx-form" }, script.runLabel ?? (script.skipPreview ? "Lancer" : "Voir l'aperçu →")),
      ],
    };
  }

  // 2. Aperçu
  function contextFor(id, s) {
    return K.createContext({
      signal: s.controller.signal,
      status: (text) => {
        s.statusText = text;
        if (current === id && isOpen()) {
          const el = pop.querySelector(".status-text");
          if (el) el.textContent = text;
        }
      },
      log: (msg, tone = "") => {
        const entry = { at: new Date(), msg, tone };
        s.logs.push(entry);
        if (s.logs.length > MAX_LOGS) s.logs.shift();
        console.log(
          `%c[Kyara · ${scriptOf(id).name}] ${msg}`,
          `color:${{ success: "#4ad991", warn: "#ffb347", error: "#ff6b6b", info: "#c9a3ff" }[tone] ?? "#7aa2ff"}`,
        );
        if (current === id && isOpen()) {
          const list = pop.querySelector(".log");
          if (!list) return;
          const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 20;
          list.querySelector(".empty")?.remove();
          list.append(logItem(entry));
          if (stick) list.scrollTop = list.scrollHeight;
        }
      },
    });
  }

  async function startPreview(script, s) {
    s.phase = "loading";
    s.error = null;
    s.statusText = "Préparation…";
    s.controller = new AbortController();
    const controller = s.controller;
    rerender(script.id);
    try {
      const result = await script.preview(contextFor(script.id, s), s.values);
      if (controller.signal.aborted) return;
      // Lignes décochées d'office (ex. cartes rares) ; une ligne déjà vue dans l'aperçu précédent garde son choix.
      const before = s.preview?.rows ?? s.lastRows ?? [];
      const seen = new Set(before.map((r) => r.id));
      const byDefault = new Set(result.excluded ?? []);
      s.excluded = new Set(result.rows.map((r) => r.id).filter((id) => (seen.has(id) ? s.excluded.has(id) : byDefault.has(id))));
      s.preview = result;
      s.phase = "preview";
    } catch (e) {
      if (controller.signal.aborted) return;
      console.error(e);
      s.error = e.message;
      s.phase = "params";
    }
    rerender(script.id);
  }

  function viewLoading(script, s) {
    return {
      body: h(
        "div",
        { class: "bd" },
        h("div", { class: "loading" }, h("span", { class: "spin" }), h("span", { class: "status-text" }, s.statusText)),
        h("p", { class: "empty" }, "Lecture seule : rien n'est publié pendant l'aperçu."),
      ),
      footer: [
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onClick: () => {
              s.controller.abort();
              s.phase = "params";
              render();
            },
          },
          "Annuler l'aperçu",
        ),
      ],
    };
  }

  // Valeur numérique d'une cellule (tri et totaux) : rows[].values, sinon le nombre affiché.
  const numOf = (r, key) => {
    const v = r.values?.[key] ?? r.cells[key];
    if (typeof v === "number") return v;
    const m = String(v ?? "")
      .replace(/[\s\u202f\u00a0]/g, "")
      .match(/^[+-]?\d+(?:[.,]\d+)?/);
    return m ? Number(m[0].replace(",", ".")) : null;
  };

  function viewAlbums(script, s) {
    const changes = (s.preview.wishlistChanges ??= new Map());
    const raw = s.preview.wishlist;
    const entries = Array.isArray(raw) ? raw : (raw?.items ?? raw?.characterIds);
    const wishId = (entry) => entry?.characterId ?? entry?.character?.id ?? entry;
    const wishlist = Array.isArray(entries) && entries.every((e) => /^(\d+)$/.test(String(wishId(e)))) ? new Set(entries.map((e) => String(wishId(e)))) : null;
    const values = {
      ...s.values,
      missingRarities: s.values.missingRarities ?? K.RARITIES_ASC.filter((r) => K.atMost(r, s.values.maxRarity ?? "M")),
    };
    const search = h("input", { type: "search", placeholder: "Chercher un album…", "aria-label": "Chercher un album", value: s.albumSearch ?? "" });
    const filters = h(
      "form",
      { class: "album-filters field", onSubmit: (event) => event.preventDefault() },
      search,
      script.params.map((p) => field(p, values[p.key])),
    );
    const byName = (a, b) => a.name.localeCompare(b.name, "fr");
    const byMissing = (a, b) => a.missing.length - b.missing.length || byName(a, b);
    const comparators = {
      difficulty: (a, b) => a.difficulty - b.difficulty || byMissing(a, b),
      missing: byMissing,
      progress: (a, b) => a.missing.length / a.total - b.missing.length / b.total || byMissing(a, b),
      name: byName,
    };
    const count = h("p", { class: "album-count", role: "status" });
    const list = h("div", { class: "album-list" });
    const cooldown = h("span", { class: "album-cooldown", role: "timer" });
    const cooldownBar = h("div", { class: "album-cooldown-bar", hidden: true }, cooldown);
    const remaining = () => Math.max(0, Math.ceil(((s.albumCooldownUntil ?? 0) - Date.now()) / 1000));
    let cooldownTimer;
    const updateCooldown = () => {
      clearTimeout(cooldownTimer);
      const seconds = remaining();
      const pending = !!s.albumWishlistPending;
      cooldownBar.hidden = seconds === 0 && !pending;
      const label = seconds ? `Prochaine action disponible dans ${seconds} s` : pending ? "Mise à jour…" : "";
      if (cooldown.textContent !== label) cooldown.textContent = label;
      for (const button of list.querySelectorAll("[data-wishlist-action]")) {
        button.disabled = seconds > 0 || pending || button.hasAttribute("data-wishlist-pending");
      }
      if ((seconds || pending) && cooldown.isConnected) cooldownTimer = setTimeout(updateCooldown, 250);
    };
    const refresh = () => {
      const query = search.value.trim().toLocaleLowerCase("fr");
      const rarities = new Set(values.missingRarities);
      const albums = s.preview.albums
        .filter((a) =>
          a.name.toLocaleLowerCase("fr").includes(query) &&
          (values.albumStatus === "all" || a.claimed === (values.albumStatus === "claimed")) &&
          a.missing.every((c) => rarities.has(c.rarity)),
        )
        .sort(comparators[values.albumSort] ?? comparators.difficulty);
      count.textContent = albums.length ? albums.length + " album(s) à remplir" : "Aucun album avec ces filtres.";
      list.replaceChildren(
        ...albums.map((a) => {
          const owned = a.total - a.missing.length;
          const maxMissing = K.RARITIES[Math.min(...a.missing.map(c => K.rank(c.rarity)))];
          const cards = h("ul", { class: "album-cards" });
          const feedback = h("small", { role: "status" });
          const initial = wishlist ? a.missing.every((c) => wishlist.has(String(c.id))) : null;
          const button = h("button", {
            type: "button",
            class: "btn",
            "data-wishlist-action": "",
            onClick: async () => {
              if (remaining() || s.albumWishlistPending) return;
              const added = changes.get(a.name)?.added ?? initial;
              const remove = added === true;
              changes.set(a.name, { added, pending: true });
              s.albumWishlistPending = true;
              s.albumCooldownUntil = Date.now() + 10000;
              updateButtons();
              updateCooldown();
              try {
                await contextFor(script.id, s).api("/me/wishlist/series" + (remove ? "/remove" : ""), {
                  method: "POST",
                  body: { series: a.name },
                  retries: 0,
                  timeoutMs: 12000,
                });
                changes.set(a.name, { added: !remove });
              } catch (error) {
                if (error.status === 429) {
                  const seconds = Number(error.message.match(/dans\s+(\d+)\s*s/i)?.[1]) || 10;
                  s.albumCooldownUntil = Date.now() + seconds * 1000;
                  changes.set(a.name, { added });
                  updateCooldown();
                } else {
                  changes.set(a.name, { added, message: error.message });
                }
              }
              s.albumWishlistPending = false;
              updateCooldown();
              if (feedback.isConnected) updateButtons();
              else if (list.isConnected) refresh();
              else rerender(script.id);
            },
          });
          const updateButtons = () => {
            const result = changes.get(a.name);
            const added = result?.added ?? initial;
            const partial = added === false && !result && wishlist?.size && a.missing.some((c) => wishlist.has(String(c.id)));
            button.textContent = added === true ? "✕ Retirer les cartes de mes envies" : "♡ Ajouter les cartes manquantes à mes envies";
            button.toggleAttribute("data-wishlist-pending", !!result?.pending);
            button.disabled = !!result?.pending || !!s.albumWishlistPending || remaining() > 0;
            feedback.textContent = result?.pending
              ? "Mise à jour…"
              : (result?.message ?? (added === null ? "Statut indisponible" : added ? "Dans tes envies" : partial ? "Partiellement dans tes envies" : ""));
          };
          updateButtons();
          const row = h(
            "details",
            { class: "album-card" },
            h(
              "summary",
              {},
              h(
                "a",
                {
                  class: "album-title",
                  href: "/collection?" + new URLSearchParams({ serie: a.name }),
                },
                a.name,
              ),
              h("span", { class: "album-missing" },
                a.missing.length + " à trouver",
                maxMissing ? h("span", { class: "album-max-rarity", style: "--rc:" + K.COLORS[maxMissing], title: "Rareté maximale manquante : " + K.LABELS[maxMissing] }, maxMissing) : null),
              h("progress", { value: owned, max: a.total, "aria-label": "Cartes possédées" }),
              h("span", { class: "album-owned" }, owned + " / " + a.total),
              a.claimed ? h("small", { class: "album-reward" }, "Récompense déjà obtenue") : null,
            ),
            cards,
          );
          row.addEventListener("toggle", () => {
            if (!row.open || cards.childElementCount) return;
            cards.append(
              ...a.missing.map((c) =>
                h(
                  "li",
                  {},
                  h("span", { class: "rdot", style: "--rc:" + K.COLORS[c.rarity], title: K.LABELS[c.rarity] }),
                  h("a", { class: "album-card-link", href: "/wiki/" + encodeURIComponent(c.id) }, c.name),
                  h("small", {}, K.LABELS[c.rarity]),
                ),
              ),
            );
          });
          return h("div", {}, row, h("div", { class: "album-count" }, button, " ", feedback));
        }),
      );
    };
    search.addEventListener("input", () => {
      s.albumSearch = search.value;
      refresh();
    });
    let updateFrame;
    filters.addEventListener("change", (event) => {
      if (event.target === search) return;
      Object.assign(values, readForm(script, filters));
      Object.assign(s.values, values);
      cancelAnimationFrame(updateFrame);
      updateFrame = requestAnimationFrame(() => {
        saveValues(script, s.values);
        refresh();
      });
    });
    refresh();
    queueMicrotask(updateCooldown);
    return {
      body: h("div", { class: "bd" }, cooldownBar, filters, count, list),
      footer: [
        h("button", { type: "button", class: "btn", onClick: () => startPreview(script, s) }, "Actualiser"),
        h("button", { type: "button", class: "btn primary", onClick: backOf(script, s).run }, "Retour au menu"),
      ],
    };
  }

  function viewPreview(script, s) {
    if (s.preview.albums) return viewAlbums(script, s);
    const pv = s.preview;
    const selectable = pv.rows.filter((r) => r.selectable);
    const included = (r) => r.selectable && !s.excluded.has(r.id);
    const count = h("span", { class: "count left" });
    const confirmBtn = h("button", { class: "btn primary", type: "button", onClick: () => startRun(script, s) }, "Confirmer et lancer");
    const all = h("input", { type: "checkbox", "aria-label": "Tout cocher" });
    const totals = pv.columns.some((c) => c.total)
      ? pv.columns.map((c, i) => (c.total ? h("td", { class: "end" }) : h("td", {}, i === 0 ? "Total (cochées)" : "")))
      : null;
    const sync = () => {
      const n = selectable.filter(included).length;
      count.textContent = pv.rows.length ? `${n}/${selectable.length} sélectionnée(s)` : "";
      confirmBtn.disabled = !pv.canRun || (selectable.length > 0 && n === 0);
      all.checked = n === selectable.length && n > 0;
      all.indeterminate = n > 0 && n < selectable.length;
      totals?.forEach((td, i) => {
        const c = pv.columns[i];
        if (c.total) td.textContent = K.fmt(Math.round(pv.rows.filter(included).reduce((t, r) => t + (numOf(r, c.key) ?? 0), 0)));
      });
    };
    // Remarque et pastille de rareté dans la première colonne de texte (nom de la carte…).
    const noteCol = Math.max(
      0,
      pv.columns.findIndex((c) => c.align !== "end"),
    );
    const setIncluded = (r, tr, on) => {
      on ? s.excluded.delete(r.id) : s.excluded.add(r.id);
      tr.classList.toggle("off", !on);
      const box = tr.querySelector("td.sel input");
      if (box) box.checked = on;
    };
    const rowEls = new Map(
      pv.rows.map((r) => {
        const tr = h(
          "tr",
          { class: r.selectable && s.excluded.has(r.id) ? "off" : "" },
          h(
            "td",
            { class: "sel" },
            r.selectable
              ? h("input", {
                  type: "checkbox",
                  checked: !s.excluded.has(r.id),
                  "aria-label": "Inclure cette ligne",
                  onChange: (e) => {
                    setIncluded(r, tr, e.target.checked);
                    sync();
                  },
                })
              : null,
          ),
          pv.columns.map((c, i) =>
            h(
              "td",
              { class: c.align === "end" ? "end" : "" },
              i === noteCol && r.rarity ? h("span", { class: "rdot", style: `--rc:${K.COLORS[r.rarity]}`, title: K.LABELS[r.rarity] }) : null,
              String(r.cells[c.key] ?? ""),
              i === noteCol && r.note ? h("span", { class: "note" }, r.note) : null,
            ),
          ),
        );
        if (!r.selectable) tr.classList.add("off");
        return [r, tr];
      }),
    );
    all.addEventListener("change", () => {
      for (const r of selectable) setIncluded(r, rowEls.get(r), all.checked);
      sync();
    });
    // Tri : clic sur un en-tête (croissant, puis décroissant).
    const tbody = h("tbody", {}, [...rowEls.values()]);
    const sortBy = (c, th) => {
      const dir = s.sort?.key === c.key && s.sort.dir === 1 ? -1 : 1;
      s.sort = { key: c.key, dir };
      th.parentElement.querySelectorAll("th").forEach((x) => x.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", dir === 1 ? "ascending" : "descending");
      const sorted = [...pv.rows].sort((a, b) => {
        const x = numOf(a, c.key),
          y = numOf(b, c.key);
        const cmp = x != null && y != null ? x - y : String(a.cells[c.key] ?? "").localeCompare(String(b.cells[c.key] ?? ""), "fr");
        return cmp * dir;
      });
      tbody.replaceChildren(...sorted.map((r) => rowEls.get(r)));
    };
    sync();
    return {
      body: h(
        "div",
        { class: "bd" },
        h("p", { class: "summary" }, pv.summary),
        pv.warnings?.length
          ? h(
              "ul",
              { class: "warn-list" },
              pv.warnings.map((w) => h("li", {}, w)),
            )
          : null,
        pv.rows.length
          ? h(
              "div",
              { class: "tbl-wrap" },
              h(
                "table",
                {},
                h(
                  "thead",
                  {},
                  h(
                    "tr",
                    {},
                    h("th", { class: "sel" }, selectable.length ? all : null),
                    pv.columns.map((c) => {
                      const th = h(
                        "th",
                        {
                          class: `sortable${c.align === "end" ? " end" : ""}`,
                          title: "Trier",
                          onClick: () => sortBy(c, th),
                        },
                        c.label,
                      );
                      return th;
                    }),
                  ),
                ),
                tbody,
                totals ? h("tfoot", {}, h("tr", {}, h("td", { class: "sel" }), totals)) : null,
              ),
            )
          : null,
      ),
      footer: [
        count,
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onClick: () => {
              s.phase = "params";
              s.preview = null;
              close();
            },
          },
          "Annuler",
        ),
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onClick: () => {
              s.phase = "params";
              render();
            },
          },
          "← Modifier",
        ),
        confirmBtn,
      ],
    };
  }

  // 3. Exécution
  async function startRun(script, s) {
    s.phase = "running";
    s.logs = [];
    s.statusText = "Démarrage…";
    s.controller = new AbortController();
    const ctx = contextFor(script.id, s);
    const plan = { excludedIds: new Set(s.excluded), state: s.preview?.state };
    rerender(script.id);
    try {
      await script.run(ctx, s.values, plan);
    } catch (e) {
      if (!(e instanceof K.StoppedError)) {
        console.error(e);
        ctx.log(`✖ ${e.message}`, "error");
      }
    }
    if (s.controller.signal.aborted) ctx.log("Arrêté.", "warn");
    s.phase = "done";
    s.lastRows = s.preview?.rows ?? null; // choix des lignes repris par « Retour »
    s.preview = null;
    s.outcome = s.logs.some((l) => l.tone === "error") ? "error" : "done";
    // Vu tout de suite si le popover montre ce script ; sinon, marque sur le menu.
    s.seen = current === script.id && isOpen();
    rerender(script.id);
  }

  const logItem = ({ at, msg, tone }) => h("li", {}, h("time", {}, at.toLocaleTimeString("fr-FR")), h("span", { class: tone }, msg));

  async function copyLog(s, button) {
    const text = s.logs.map(({ at, msg }) => `${at.toLocaleTimeString("fr-FR")}  ${msg}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copié ✓";
    } catch {
      button.textContent = "Copie impossible";
    }
    setTimeout(() => (button.textContent = "Copier le journal"), 1500);
  }

  function viewRun(script, s) {
    const running = s.phase === "running";
    const stopping = running && s.controller.signal.aborted;
    const copy = h("button", { class: "btn link left", type: "button", onClick: () => copyLog(s, copy) }, "Copier le journal");
    const list = h(
      "ul",
      { class: "log", "aria-live": "polite" },
      s.logs.length ? s.logs.map(logItem) : h("li", { class: "empty" }, "Aucun message pour l'instant."),
    );
    requestAnimationFrame(() => {
      list.scrollTop = list.scrollHeight;
    });
    return {
      body: h(
        "div",
        { class: "bd" },
        h(
          "div",
          { class: `status${running ? "" : " done"}` },
          h("span", { class: "spin" }),
          h("span", { class: "status-text" }, running ? s.statusText : `Terminé. ${s.statusText}`),
        ),
        list,
      ),
      footer: running
        ? [
            copy,
            h(
              "button",
              {
                class: "btn",
                type: "button",
                onClick: close,
                title: "Le script continue en arrière-plan",
              },
              "Masquer",
            ),
            h(
              "button",
              {
                class: "btn danger",
                type: "button",
                disabled: stopping,
                onClick: () => {
                  s.controller.abort();
                  render();
                },
              },
              stopping ? "Arrêt en cours…" : "Arrêter",
            ),
          ]
        : [
            copy,
            h(
              "button",
              {
                class: "btn",
                type: "button",
                onClick: () => {
                  s.phase = "params";
                  close();
                },
              },
              "Fermer",
            ),
            h(
              "button",
              {
                class: "btn primary",
                type: "button",
                onClick: () => {
                  s.phase = "params";
                  render();
                },
              },
              "Nouveau lancement",
            ),
          ],
    };
  }
})();
