(() => {
  const K = globalThis.KyaraExt;

  K.register({
    id: "albums-a-remplir",
    name: "Albums à remplir",
    icon: "▤",
    category: "Collection",
    short: "Albums incomplets de la collection actuelle",
    description: "Liste les albums d’au moins cinq cartes encore incomplets dans ta collection, y compris ceux dont la récompense a déjà été obtenue.",
    params: [
      {
        key: "missingRarities",
        label: "Raretés des cartes manquantes",
        type: "raritySet",
        default: null,
        help: "Toutes les cartes manquantes d’un album doivent être dans les raretés sélectionnées.",
      },
      {
        key: "albumStatus",
        label: "Récompense d’album",
        type: "select",
        default: "unclaimed",
        options: [
          ["unclaimed", "À obtenir"],
          ["all", "Tous les albums incomplets"],
          ["claimed", "Déjà obtenue (défis quotidiens)"],
        ],
      },
      {
        key: "albumSort",
        label: "Trier par",
        type: "select",
        default: "difficulty",
        options: [
          ["difficulty", "Facilité de complétion"],
          ["missing", "Moins de cartes manquantes"],
          ["progress", "Progression la plus élevée"],
          ["name", "Nom de l’album"],
        ],
        help: "La facilité combine le nombre de cartes manquantes et leur rareté. Une légendaire pèse plus que quatre communes.",
      },
    ],
    async preview(ctx) {
      ctx.status("Lecture de la collection et des missions…");
      const [catalog, collection, progress, wishlist] = await Promise.all([
        ctx.catalog(),
        ctx.api("/me/collection?lean=1"),
        ctx.api("/me/progress"),
        ctx.api("/me/wishlist").catch(() => null),
      ]);
      if (!Array.isArray(progress?.series)) throw new Error("Historique des missions d’albums indisponible.");
      const completed = new Set(progress.series.filter((s) => s.claimed ?? s.completedAt).map((s) => s.series));
      const owned = new Set(collection.filter(c => c.qty > 0).map(c => String(c.characterId)));
      const albums = new Map();
      for (const card of catalog.values()) {
        if (!card.series) continue;
        if (!albums.has(card.series)) albums.set(card.series, { name: card.series, total: 0, missing: [] });
        const album = albums.get(card.series);
        album.total++;
        if (!owned.has(String(card.id))) album.missing.push(card);
      }
      const matches = [...albums.values()]
        .filter((a) => a.total >= 5 && a.missing.length)
        .map((a) => ({
          ...a,
          claimed: completed.has(a.name),
          difficulty: a.missing.reduce((score, card) => score + (K.RECYCLE[card.rarity] ?? K.RECYCLE.M), 0),
        }));
      return {
        albums: matches,
        wishlist,
        rows: [],
        columns: [],
        canRun: false,
      };
    },
  });
})();
