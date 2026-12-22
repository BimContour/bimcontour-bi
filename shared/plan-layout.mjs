function distanceToContour(x, y, rings) {
  let distance = Infinity;
  for (const { points } of rings) {
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      const dx = bx - ax;
      const dy = by - ay;
      const lengthSquared = dx * dx + dy * dy;
      const along = lengthSquared ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared)) : 0;
      distance = Math.min(distance, Math.hypot(x - ax - along * dx, y - ay - along * dy));
    }
  }
  return distance;
}

function contourCenter(paths) {
  const rings = paths.filter(({ closed }) => closed);
  if (rings.length) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const { points } of rings) {
      for (const [, y] of points) {
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    let center;
    let clearance = 0;
    // Sample the filled intervals using the same even-odd rule as the SVG.
    for (const fraction of [0.5, 0.25, 0.75, 0.125, 0.875]) {
      const y = minY + (maxY - minY) * fraction;
      const crossings = [];
      for (const { points } of rings) {
        for (let i = 0; i < points.length; i++) {
          const [ax, ay] = points[i];
          const [bx, by] = points[(i + 1) % points.length];
          if ((ay > y) !== (by > y)) crossings.push(ax + (bx - ax) * (y - ay) / (by - ay));
        }
      }
      crossings.sort((a, b) => a - b);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        if (crossings[i + 1] - crossings[i] <= 2 * clearance) continue;
        const x = (crossings[i] + crossings[i + 1]) / 2;
        const distance = distanceToContour(x, y, rings);
        if (distance <= clearance) continue;
        clearance = distance;
        center = [x, y];
      }
    }
    if (center) return center;
  }
  let longest = 0;
  let center = paths[0].points[0];
  for (const { points } of paths) {
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1];
      const [bx, by] = points[i];
      const length = Math.hypot(bx - ax, by - ay);
      if (length <= longest) continue;
      longest = length;
      center = [(ax + bx) / 2, (ay + by) / 2];
    }
  }
  return center;
}

export function layoutPlan(elements, modelAxes) {
  const axes = [];
  const seen = new Set();
  for (const { name, points } of modelAxes) {
    if (points.length < 2 || !points.every((point) => point.length === 2 && point.every(Number.isFinite))) continue;
    const vertices = points.map((point) => point.map((n) => Math.round(n * 1000)).join(','));
    const forward = vertices.join(';');
    const reversed = vertices.reverse().join(';');
    const key = JSON.stringify([name, forward < reversed ? forward : reversed]);
    if (seen.has(key)) continue;
    seen.add(key);
    axes.push({ name, points });
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { points } of [...elements.flatMap(({ paths }) => paths), ...axes]) {
    for (const [x, y] of points) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  // Convert metres to SVG centimetres and invert the vertical axis.
  const point = ([x, y]) => [Number(((x - minX) * 100).toFixed(2)), Number(((maxY - y) * 100).toFixed(2))];
  const path = (points) => points.map((xy, i) => {
    const [x, y] = point(xy);
    return `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');
  return {
    width: Math.max(1, (maxX - minX) * 100),
    height: Math.max(1, (maxY - minY) * 100),
    axes: axes.map(({ name, points }) => ({
      name, path: path(points), ends: [point(points[0]), point(points.at(-1))],
    })),
    items: elements.map(({ row, paths }) => ({
      ...row,
      path: paths.map(({ points, closed }) => path(points) + (closed ? ' Z' : '')).join(' '),
      labelPoint: ['Помещение', 'Дверь', 'Стена'].includes(row.category) ? point(contourCenter(paths)) : null,
    })),
  };
}
