/*
 * Recycle les doublons dont le prix de mise en vente, après 7 % de taxe, rapporte moins que le recyclage.
 *
 * API du site (Kyara Plus) :
 *   POST /me/collection/:id/recycle  { qty }
 * Hors cartes épinglées, en vente ou proposées dans une offre d'échange ouverte.
 */
(() => {
  const K = globalThis.KyaraExt;
  const { LABELS, fmt } = K;
  const { params: pricingParams, reference, priceFor, loadPricingInputs, loadBuyOrders } = K.salePricing;
  const M = K.marche;
  const netAfterTax = (price) => (price * 93) / 100;

  K.register({
    id: "recyclage",
    name: "Recycler les doublons",
    icon: "♻️",
    category: "Collection",
    short: "Net de vente après 7 % de taxe < recyclage",
    description: "Recycle les doublons dont le prix de mise en vente, après 7 % de taxe, rapporte moins que le recyclage. Pour une enchère, le calcul utilise la mise de départ.",
    params: [
      ...pricingParams,
      { key: "rarities", label: "Raretés", type: "raritySet", default: [...K.RARITIES] },
      { key: "keepCopies", label: "Exemplaires à toujours garder", type: "number", default: 1, min: 1, max: 50 },
      { key: "delayMs", label: "Pause entre deux cartes (ms)", type: "number", default: 800, min: 0, max: 60000, group: "advanced" },
    ],

    async preview(ctx, p) {
      if (!p.rarities.length) throw new Error("Choisis au moins une rareté.");
      ctx.status("Lecture de la collection et des annonces…");
      const [catalog, collection, busy, config] = await Promise.all([ctx.catalog(), ctx.api("/me/collection?lean=1"), ctx.busyCards(), ctx.config()]);
      const spares = K.spares(collection, catalog, { keepCopies: Math.max(1, p.keepCopies), rarities: p.rarities, busy: busy.ids });
      const prices = await ctx.loadPrices(spares.map((x) => x.card.id));
      const candidates = spares
        .map((x) => ({ ...x, market: prices.get(x.card.id), ref: reference(p, prices.get(x.card.id)) }))
        .filter((x) => Number.isFinite(x.ref) && x.ref > 0);
      const learned = M.learnedMins();
      const study = p.position === "etude" && candidates.length > 0;
      const demand = study ? await M.scanDemand(ctx, p, (await ctx.me()).id, prices) : null;
      const studyParams = { ...p, minGain: -Infinity, minDemand: 0, netAboveRecycle: false };
      const rows = [];
      let failed = 0;
      let checked = 0;
      for (const batch of K.chunk(candidates, 4)) {
        ctx.checkStopped();
        ctx.status(`Calcul du prix de mise en vente : ${checked}/${candidates.length} cartes…`);
        const results = await Promise.all(batch.map(async (x) => {
          const recycle = K.recycleOf(x.card.rarity, config);
          try {
            const inputs = await loadPricingInputs(ctx, p, x, recycle, learned, { allowFallback: false, includeOrders: false });
            let price = study ? (await M.study(ctx, studyParams, demand, inputs)).start : priceFor(p, inputs).price;
            if (!Number.isFinite(price) || price <= 0 || netAfterTax(price) >= recycle) return;
            // Un ordre d'achat peut uniquement relever le prix. Il suffit de le lire pour les candidats au recyclage.
            if (!study && p.type === "fixed") {
              const orders = await loadBuyOrders(ctx, x.card.id);
              price = priceFor(p, { ...inputs, bestOrder: orders?.[0]?.price ?? null }).price;
            }
            const net = netAfterTax(price);
            if (net < recycle) return { ...x, price, recycle, net };
          } catch (e) {
            if (e instanceof K.StoppedError) return;
            failed++;
          }
        }));
        ctx.checkStopped();
        rows.push(...results.filter(Boolean));
        checked += batch.length;
      }
      rows.sort((a, b) => K.rank(b.card.rarity) - K.rank(a.card.rarity) || a.card.name.localeCompare(b.card.name, "fr"));
      const gained = rows.reduce((s, r) => s + r.n * r.recycle, 0);
      const warnings = ["Le recyclage est définitif : les cartes recyclées sont détruites."];
      if (failed) warnings.push(`${failed} carte(s) ignorée(s) : données de marché indisponibles.`);

      return {
        summary: rows.length
          ? `${rows.reduce((s, r) => s + r.n, 0)} exemplaire(s) de ${rows.length} carte(s) à recycler pour ${fmt(gained)} ◆.`
          : "Aucun doublon à recycler avec ces réglages.",
        warnings,
        columns: [
          { key: "card", label: "Carte" },
          { key: "n", label: "Exemplaires", align: "end", total: true },
          { key: "price", label: study || p.type === "auction" ? "Mise de départ" : "Prix de mise en vente", align: "end" },
          { key: "net", label: "Net de vente après taxe", align: "end" },
          { key: "gain", label: "Recyclage", align: "end", total: true },
        ],
        rows: rows.map((r) => ({
          id: r.card.id,
          rarity: r.card.rarity,
          selectable: true,
          values: { n: r.n, price: r.price, net: r.net, gain: r.n * r.recycle },
          cells: {
            card: `${r.card.name} (${LABELS[r.card.rarity] ?? r.card.rarity})`,
            n: r.n,
            price: fmt(r.price),
            net: fmt(r.net),
            gain: `${fmt(r.n * r.recycle)} (${r.recycle} × ${r.n})`,
          },
        })),
        canRun: rows.length > 0,
        state: { rows },
      };
    },

    async run(ctx, p, { excludedIds, state }) {
      const queue = state.rows.filter((r) => !excludedIds.has(r.card.id));
      let done = 0,
        gained = 0;
      for (const r of queue) {
        ctx.checkStopped();
        ctx.status(`Recyclage ${done + 1}/${queue.length} : ${r.card.name}…`);
        try {
          const res = await ctx.api(`/me/collection/${r.card.id}/recycle`, { method: "POST", body: { qty: r.n } });
          done++;
          const got = typeof res?.gained === "number" ? res.gained : r.n * r.recycle;
          gained += got;
          ctx.log(`♻️ ${r.card.name} ×${r.n} — +${fmt(got)} ◆`, "success");
        } catch (e) {
          if (e instanceof K.StoppedError) throw e;
          ctx.log(`✖ ${r.card.name} : ${e.message}`, "error");
        }
        await ctx.sleep(p.delayMs);
      }
      ctx.status(`${done}/${queue.length} carte(s) recyclée(s), +${fmt(gained)} ◆.`);
    },
  });
})();
