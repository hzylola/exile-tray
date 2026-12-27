const layer = document.getElementById("layer");

window.exileOverlay.onUpdate((payload) => {
  layer.innerHTML = "";
  if (!payload || !payload.found || !payload.badges || payload.badges.length === 0) {
    const pill = document.createElement("div");
    pill.className = "pill";
    pill.textContent = (payload && payload.status) || "Runeshape panel not found";
    layer.appendChild(pill);
    return;
  }
  for (const badge of payload.badges) {
    const node = document.createElement("div");
    node.className = "badge";
    node.style.left = `${Math.max(0, badge.x * 100)}%`;
    node.style.top = `${Math.max(0, badge.y * 100)}%`;
    node.textContent = badge.priceText;
    if (badge.detail) {
      const detail = document.createElement("small");
      detail.textContent = badge.detail;
      node.appendChild(detail);
    }
    layer.appendChild(node);
  }
});
