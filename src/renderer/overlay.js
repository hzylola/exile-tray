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
      const node = renderBadge(badge);
      layer.appendChild(node);
      fitBottomBadge(node, badge);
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
  if (badge.placement === "bottom") anchor.classList.add("bottom");
  if (badge.rumour) anchor.classList.add("rumour");
  const range = Boolean(badge.low && badge.high && !badge.placeholder);
  const unsure = badge.placement === "bottom" && badge.priceText === "?";
  const label = !unsure && !badge.placeholder && (badge.label || badge.priceText === "No poe.ninja data" || badge.priceText === "Not tradeable" || badge.priceText === "?");
  const plain = badge.placeholder || label || unsure;
  const sizePx = badge.placement === "bottom" ? (badge.sizePx || 11) : (range || plain ? 13 : (badge.sizePx || 13));
  if (range) {
    const node = document.createElement("div");
    node.className = "gamble";
    if (badge.placement === "bottom") node.style.fontSize = `${sizePx}px`;
    node.appendChild(endBadge(badge.low, sizePx, badge.placement === "bottom"));
    const dash = document.createElement("span");
    dash.className = "dash";
    dash.textContent = "–";
    if (badge.placement === "bottom") dash.style.fontSize = `${sizePx}px`;
    node.appendChild(dash);
    node.appendChild(endBadge(badge.high, sizePx, badge.placement === "bottom"));
    if (badge.recommended) {
      node.classList.add("recommended");
      const star = document.createElement("span");
      star.className = "star";
      star.textContent = "★";
      node.appendChild(star);
    }
    anchor.appendChild(node);
    return anchor;
  }
  const node = document.createElement("div");
  if (unsure) {
    node.className = "badge placeholder";
    node.textContent = "?";
    node.style.fontSize = `${sizePx}px`;
    anchor.appendChild(node);
    return anchor;
  }
  if (label) {
    const kind = badge.label === "not-tradeable" || badge.priceText === "Not tradeable" ? "not-tradeable" : "no-data";
    node.className = `badge label label-${kind}${badge.recommended ? " recommended" : ""}`;
    node.textContent = kind === "not-tradeable" ? "Not tradeable" : "No poe.ninja data";
    if (badge.placement === "bottom") node.style.fontSize = `${Math.max(8, sizePx - 1)}px`;
    if (badge.recommended) {
      const star = document.createElement("span");
      star.className = "star";
      star.textContent = "★";
      node.appendChild(star);
    }
    anchor.appendChild(node);
    return anchor;
  }
  const tier = badge.tier && badge.tier !== "plain" ? ` tier-${badge.tier}` : "";
  const pending = badge.placeholder ? " placeholder" : "";
  const size = badge.placement === "bottom" || sizePx === 13 ? "" : ` size-${sizePx}`;
  node.className = `badge${tier}${pending}${size}${badge.recommended ? " recommended" : ""}${badge.rumour ? " rumour" : ""}`;
  if (badge.placement === "bottom") node.style.fontSize = `${sizePx}px`;
  node.textContent = badge.placeholder ? "…" : badge.priceText;
  if (badge.recommended) {
    const star = document.createElement("span");
    star.className = "star";
    star.textContent = "★";
    node.appendChild(star);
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

function fitBottomBadge(anchor, badge) {
  if (badge.placement !== "bottom" || !(badge.fitWidth > 0)) return;
  const apply = () => {
    anchor.style.transform = "translate(-50%, calc(-100% - 1px))";
    const hostWidth = layer.clientWidth || window.innerWidth;
    const limit = badge.fitWidth * hostWidth;
    const width = Math.max(anchor.scrollWidth, anchor.getBoundingClientRect().width);
    if (width > limit && limit > 8) {
      anchor.style.transform = `translate(-50%, calc(-100% - 1px)) scale(${limit / width})`;
      anchor.style.transformOrigin = "50% 100%";
    }
  };
  apply();
  requestAnimationFrame(apply);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(apply);
}

function endBadge(end, sizePx, compact) {
  const node = document.createElement("span");
  const tier = end.tier && end.tier !== "plain" ? ` tier-${end.tier}` : "";
  node.className = `badge${tier}`;
  if (compact && sizePx) node.style.fontSize = `${sizePx}px`;
  node.textContent = end.text;
  return node;
}
