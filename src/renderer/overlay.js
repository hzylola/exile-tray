const layer = document.getElementById("layer");

window.exileOverlay.onUpdate((payload) => {
  layer.innerHTML = "";
  if (payload && !payload.clear) {
    if (payload.scanning) {
      const pill = document.createElement("div");
      pill.className = "pill scanning";
      pill.textContent = "Scanning…";
      layer.appendChild(pill);
    }
    if (!payload.scanning && (!payload.found || !payload.badges || payload.badges.length === 0)) {
      const pill = document.createElement("div");
      pill.className = "pill";
      pill.textContent = payload.status || "Runeshape panel not found";
      layer.appendChild(pill);
    }
    for (const badge of payload.badges || []) {
      layer.appendChild(renderBadge(badge));
    }
  }
  const paintId = payload && payload.paintId;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.exileOverlay.painted(paintId);
    });
  });
});

function renderBadge(badge) {
  const anchor = document.createElement("div");
  anchor.className = "anchor";
  anchor.style.left = `${Math.max(0, badge.x * 100)}%`;
  anchor.style.top = `${Math.max(0, badge.y * 100)}%`;
  const range = Boolean(badge.low && badge.high && !badge.placeholder);
  const label = !badge.placeholder && (badge.label || badge.priceText === "No poe.ninja data" || badge.priceText === "Not tradeable" || badge.priceText === "?");
  const plain = badge.placeholder || label;
  const sizePx = range || plain ? 13 : (badge.sizePx || 13);
  if (range) {
    const node = document.createElement("div");
    node.className = "gamble";
    node.appendChild(endBadge(badge.low));
    const dash = document.createElement("span");
    dash.className = "dash";
    dash.textContent = "–";
    node.appendChild(dash);
    node.appendChild(endBadge(badge.high));
    anchor.appendChild(node);
    return anchor;
  }
  const node = document.createElement("div");
  if (label) {
    const kind = badge.label === "not-tradeable" || badge.priceText === "Not tradeable" ? "not-tradeable" : "no-data";
    node.className = `badge label label-${kind}`;
    node.textContent = kind === "not-tradeable" ? "Not tradeable" : "No poe.ninja data";
    anchor.appendChild(node);
    return anchor;
  }
  const tier = badge.tier && badge.tier !== "plain" ? ` tier-${badge.tier}` : "";
  const pending = badge.placeholder ? " placeholder" : "";
  const size = sizePx === 13 ? "" : ` size-${sizePx}`;
  node.className = `badge${tier}${pending}${size}`;
  node.textContent = badge.placeholder ? "…" : badge.priceText;
  if (badge.detail && !badge.placeholder) {
    const detail = document.createElement("small");
    detail.textContent = badge.detail;
    node.appendChild(detail);
  }
  anchor.appendChild(node);
  if (!plain && badge.trend) {
    const mark = document.createElement("span");
    mark.className = `t ${badge.trend}`;
    mark.style.fontSize = `${sizePx}px`;
    mark.textContent = badge.trend === "up" ? "▲" : badge.trend === "down" ? "▼" : "–";
    anchor.appendChild(mark);
  }
  return anchor;
}

function endBadge(end) {
  const node = document.createElement("span");
  const tier = end.tier && end.tier !== "plain" ? ` tier-${end.tier}` : "";
  node.className = `badge${tier}`;
  node.textContent = end.text;
  return node;
}
