import { roads, station, points } from './terrain.js';

function admits(road, vehicle) {
  return !road.closed && road.width >= vehicle.width && road.grade <= vehicle.grade;
}

function choices(graph, node, vehicle) {
  return graph.flatMap(road => {
    if (!admits(road, vehicle)) return [];
    if (road.from === node) return [{ road, to: road.to }];
    if (road.to === node && !road.oneWay) return [{ road, to: road.from }];
    return [];
  });
}

export function pathBetween(from, to, vehicle, graph = roads) {
  const settled = new Set();
  const pending = new Map([[from, { minutes: 0, nodes: [from], roads: [] }]]);
  while (pending.size) {
    const next = [...pending.entries()].sort((a,b) => a[1].minutes - b[1].minutes
      || a[0].localeCompare(b[0]))[0];
    const [node, route] = next;
    if (node === to) return route;
    pending.delete(node);
    settled.add(node);
    for (const neighbor of choices(graph, node, vehicle)) {
      if (settled.has(neighbor.to)) continue;
      const minutes = route.minutes + neighbor.road.minutes;
      const prior = pending.get(neighbor.to);
      if (prior && prior.minutes <= minutes) continue;
      pending.set(neighbor.to, { minutes, nodes: [...route.nodes, neighbor.to],
        roads: [...route.roads, neighbor.road.id] });
    }
  }
  return null;
}

export function itinerary(area, vehicle, graph = roads) {
  const out = pathBetween(station.well, area.id, vehicle, graph);
  const back = pathBetween(area.id, station.well, vehicle, graph);
  if (!out || !back) return null;
  const watering = 16;
  return {
    out, back, watering, elapsed: out.minutes + watering + back.minutes,
    names: out.nodes.map(id => points[id].name),
  };
}
