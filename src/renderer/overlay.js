const layer = document.getElementById("layer");

window.exileOverlay.onUpdate((payload) => {
  layer.innerHTML = "";
  if (payload && payload.scanning) {
    const pill = document.createElement("div");
    pill.className = "pill scanning";
    pill.textContent = "Scanning…";
    layer.appendChild(pill);
  }
  if (!payload || (!payload.scanning && (!payload.found || !payload.badges || payload.badges.length === 0))) {
    if (!(payload && payload.scanning)) {
      const pill = document.createElement("div");
      pill.className = "pill";
      pill.textContent = (payload && payload.status) || "Runeshape panel not found";
      layer.appendChild(pill);
    }
    if (!payload || !payload.badges || payload.badges.length === 0) return;
  }
  for (const badge of payload.badges || []) {
    const node = document.createElement("div");
    const tier = badge.tier && badge.tier !== "plain" ? ` tier-${badge.tier}` : "";
    const pending = badge.placeholder ? " placeholder" : "";
    node.className = `badge${tier}${pending}${badge.priceText === "?" ? " unpriced" : ""}`;
    node.style.left = `${Math.max(0, badge.x * 100)}%`;
    node.style.top = `${Math.max(0, badge.y * 100)}%`;
    node.textContent = badge.placeholder ? "…" : badge.priceText;
    if (badge.detail && !badge.placeholder) {
      const detail = document.createElement("small");
      detail.textContent = badge.detail;
      node.appendChild(detail);
    }
    layer.appendChild(node);
  }
});
