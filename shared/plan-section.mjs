// Stitch section edges using a 0.1 mm grid. Disconnected contours are kept as separate paths.
export function stitchPlanSegments(segments, cancelPaired = false) {
  const nodes = new Map();
  const edges = new Map();
  const pointKey = (point) => point.map((n) => Math.round(n * 10_000)).join(',');
  function addSegment(a, b) {
    const start = pointKey(a);
    const end = pointKey(b);
    if (start === end) return;
    const key = start < end ? `${start}|${end}` : `${end}|${start}`;
    const existing = edges.get(key);
    if (existing) {
      if (cancelPaired) existing.cancelled = !existing.cancelled;
      return;
    }
    const edge = { start, end, used: false };
    edges.set(key, edge);
    for (const [id, point] of [[start, a], [end, b]]) {
      if (!nodes.has(id)) nodes.set(id, { point, edges: [] });
      nodes.get(id).edges.push(edge);
    }
  }
  for (const [a, b] of segments) addSegment(a, b);
  const paths = [];
  function follow(start) {
    const points = [nodes.get(start).point];
    let node = start;
    let next;
    while ((next = nodes.get(node).edges.find((edge) => !edge.used && !edge.cancelled))) {
      next.used = true;
      node = next.start === node ? next.end : next.start;
      if (node === start) break;
      points.push(nodes.get(node).point);
    }
    const closed = node === start;
    if (points.length >= (closed ? 3 : 2)) paths.push({ points, closed });
  }
  for (const [key, node] of nodes) {
    if (node.edges.filter((edge) => !edge.cancelled).length === 1) follow(key);
  }
  for (const edge of edges.values()) {
    if (!edge.used && !edge.cancelled) follow(edge.start);
  }
  return paths;
}

// Intersect indexed or unindexed triangles with a horizontal plane.
export function meshSection(positions, indices, height) {
  const segments = [];
  const count = indices?.length || positions.length / 3;
  for (let i = 0; i + 2 < count; i += 3) {
    const triangle = [0, 1, 2].map((j) => 3 * (indices?.length ? indices[i + j] : i + j));
    const intersections = [];
    for (let j = 0; j < 3; j++) {
      const a = triangle[j];
      const b = triangle[(j + 1) % 3];
      const za = positions[a + 2];
      const zb = positions[b + 2];
      if ((za < height) === (zb < height)) continue;
      const ratio = (height - za) / (zb - za);
      const point = [positions[a] + ratio * (positions[b] - positions[a]),
        positions[a + 1] + ratio * (positions[b + 1] - positions[a + 1])];
      if (point.every(Number.isFinite)) intersections.push(point);
    }
    if (intersections.length === 2) segments.push(intersections);
  }
  return stitchPlanSegments(segments);
}
