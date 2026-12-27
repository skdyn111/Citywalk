// Pure geometry checks from V9.3 g3b1-protocol, provider and routing/common.
export function pointDistanceMeters(a, b) {
  const radians = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * radians / 2) ** 2
    + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin((b.lng - a.lng) * radians / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

// The legacy walk resource meters all directions. Modes sharing an upstream
// endpoint still have distinct single-use authorization tickets.
export const routeModes=Object.freeze(['walk','bike','shared','transit'])
export const cycling=mode=>mode==='bike'||mode==='shared'
export const directionEndpoint=mode=>mode==='walk'?'https://restapi.amap.com/v5/direction/walking':
  cycling(mode)?'https://restapi.amap.com/v5/direction/bicycling':
  mode==='transit'?'https://restapi.amap.com/v5/direction/transit/integrated':null
export const matchesDirection=(expected,actual,endpoint)=>
  routeModes.includes(expected)&&expected===actual&&directionEndpoint(expected)===endpoint

export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const finite = value => typeof value === 'number' && Number.isFinite(value);
export const nonempty = value => typeof value === 'string' && value.trim().length > 0;
export const B1_LIMITS = Object.freeze({ endpoint_offset_m: 30, step_gap_m: 10, distance_tolerance_m: 20, distance_tolerance_ratio: 0.05, max_distance_m: 6000, max_duration_s: 7200 });
export const B1_PROTOCOL_CODES = Object.freeze(['HTTP_ERROR', 'QUOTA_EXCEEDED', 'PROVIDER_AUTH_ERROR', 'PROVIDER_ERROR', 'NO_WALKING_PATH', 'INVALID_DISTANCE', 'INVALID_DURATION', 'INVALID_STEPS', 'INVALID_STEP_DISTANCE', 'STEP_DISTANCE_MISMATCH', 'INVALID_POLYLINE', 'STEP_GEOMETRY_GAP', 'STEP_GEOMETRY_DISTANCE_EXCEEDED', 'ENDPOINT_OFFSET_EXCEEDED', 'DIRECTION_MISMATCH', 'INVALID_THRESHOLDS']);
const fail = code => ({ ok: false, error: { code } });
const numeric = value => finite(value) ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/u.test(value) ? Number(value) : NaN;
const quota = new Set(['10003', '10004', '10010', '10019', '10020', '10021', '10044']);
const auth = new Set(['10001', '10002', '10005', '10006', '10007', '10008', '10009', '10012', '10013']);

function limits(options) {
  if (options === undefined) return B1_LIMITS;
  if (!object(options) || Object.keys(options).some(k => !(k in B1_LIMITS))) return null;
  const result = { ...B1_LIMITS, ...options };
  return Object.entries(result).every(([k, v]) => finite(v) && v > 0 && v <= B1_LIMITS[k]) ? result : null;
}
function pair(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split(',');
  if (parts.length !== 2 || parts.some(p => !/^-?\d+(?:\.\d+)?$/u.test(p))) return null;
  const [longitude, latitude] = parts.map(Number);
  return finite(longitude) && finite(latitude) && Math.abs(longitude) <= 180 && Math.abs(latitude) <= 90 ? { longitude, latitude } : null;
}
export function rideIssue(pathIndex,field,reason,stepIndex){
  const part=stepIndex===undefined?'':'.steps['+stepIndex+']'
  return {field:'route.paths['+pathIndex+']'+part+(field?'.'+field:''),reason,pathIndex,
    ...(stepIndex===undefined?{}:{stepIndex})}
}
const reasonOf=v=>v==null?'MISSING':typeof v==='string'&&!v.trim()?'EMPTY':'TYPE'
function polyline(value) {
  if (!nonempty(value)) return reasonOf(value)
  if (value.length > 256000) return 'TOO_LONG';
  let parts;
  if (value.includes(';')) parts = value.split(';');
  else {
    const flat = value.split(','); if (flat.length % 2) return 'UNPAIRED';
    parts = []; for (let i = 0; i < flat.length; i += 2) parts.push(`${flat[i]},${flat[i + 1]}`);
  }
  if (parts.length < 2 || parts.length > 10000) return parts.length<2?'TOO_SHORT':'TOO_LONG';
  const result = parts.map(pair); return result.every(Boolean) ? result : 'INVALID_COORDINATE';
}
export function geometryError(value){
  const parsed=polyline(value)
  return typeof parsed==='string'?parsed:null
}
// Geometry provides refusal bounds only; it never creates walking distance/time.
function offset(a, b) {
  const radians = v => v * Math.PI / 180;
  const h = Math.sin(radians(b.latitude - a.latitude) / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(radians(b.longitude - a.longitude) / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}

// The transit adapter consumes points or null, never diagnostic strings.
export function parsePolyline(value){
  const points=polyline(value)
  return Array.isArray(points)?points:null
}
export {pair as parsePair,offset as geometryOffset}

/** Internal pure parser. It grants no provenance, execution permit or approval. */
export function inspectB1Protocol(request) {
  return inspectDirection(request,false)
}
export function inspectCycleProtocol(request) {
  return inspectDirection(request,true)
}
// The v5 cycling and walking contracts both supply paths[].cost.duration,
// step_distance and per-step polyline. Never substitute a speed estimate.
function inspectDirection({ origin, destination, http_status, payload, thresholds, pathIndex=0, durationField='cost.duration',durationConflict=false },ride) {
  const reject=(code,field,reason,step)=>ride?
    {ok:false,error:{code,detail:rideIssue(pathIndex,field,reason,step)}}:fail(code)
  const threshold = limits(thresholds); if (!threshold) return fail('INVALID_THRESHOLDS');
  if (!Number.isInteger(http_status) || http_status < 200 || http_status > 299) return fail(http_status === 429 ? 'QUOTA_EXCEEDED' : 'HTTP_ERROR');
  if (!object(payload) || payload.status !== '1' || payload.infocode !== '10000') {
    const info = payload?.infocode;
    const code = typeof info === 'string' ? info : finite(info) ? String(info) : '';
    return fail(quota.has(code) ? 'QUOTA_EXCEEDED' : auth.has(code) ? 'PROVIDER_AUTH_ERROR' : 'PROVIDER_ERROR');
  }
  const route = payload.route;
  if (!object(route) || !Array.isArray(route.paths) || !route.paths.length || route.paths.length > 10000 || !object(route.paths[0])) return fail(ride?'NO_CYCLING_PATH':'NO_WALKING_PATH');
  const path = route.paths[0], distance = numeric(path.distance), duration = numeric(path.cost?.duration);
  if (!finite(distance) || distance <= 0 || distance > threshold.max_distance_m)
    return reject('INVALID_DISTANCE','distance',finite(distance)?'OUT_OF_RANGE':reasonOf(path.distance))
  if (!finite(duration) || duration <= 0 || duration > threshold.max_duration_s)
    return reject('INVALID_DURATION',durationField,durationConflict?'CONFLICT':finite(duration)?'OUT_OF_RANGE':reasonOf(path.cost?.duration))
  if (!Array.isArray(path.steps) || !path.steps.length || path.steps.length > 1000)
    return reject('INVALID_STEPS','steps',!Array.isArray(path.steps)?reasonOf(path.steps):path.steps.length?'TOO_LONG':'EMPTY')
  let sum = 0, pointCount = 0, first, last, maxGap = 0, geometryDistance = 0, impossible = false;
  for (const [i,step] of path.steps.entries()) {
    if(!object(step))return reject('INVALID_STEPS','',reasonOf(step),i)
    if(!nonempty(step.instruction))return reject('INVALID_STEPS','instruction',reasonOf(step.instruction),i)
    const distance = numeric(step.step_distance);
    if (!finite(distance) || distance < 0 || distance > threshold.max_distance_m)
      return reject('INVALID_STEP_DISTANCE','step_distance',finite(distance)?'OUT_OF_RANGE':reasonOf(step.step_distance),i)
    sum += distance;
    const geometry = polyline(step.polyline); if (!Array.isArray(geometry)) return reject('INVALID_POLYLINE','polyline',geometry,i)
    pointCount += geometry.length; if (pointCount > 10000) return reject('INVALID_POLYLINE','polyline','TOTAL_TOO_LONG',i)
    let lowerBound = 0;
    for (let i = 1; i < geometry.length; i++) lowerBound += offset(geometry[i - 1], geometry[i]);
    if (lowerBound > distance + Math.max(threshold.distance_tolerance_m, distance * threshold.distance_tolerance_ratio)) impossible = true;
    geometryDistance += lowerBound;
    if (last) { const gap = offset(last, geometry[0]); maxGap = Math.max(maxGap, gap); geometryDistance += gap; }
    first ??= geometry[0]; last = geometry.at(-1);
  }
  if (sum <= 0 || Math.abs(sum - distance) > Math.max(threshold.distance_tolerance_m, distance * threshold.distance_tolerance_ratio)) return fail('STEP_DISTANCE_MISMATCH');
  if (maxGap > threshold.step_gap_m) return fail('STEP_GEOMETRY_GAP');
  if (impossible || geometryDistance > distance + Math.max(threshold.distance_tolerance_m, distance * threshold.distance_tolerance_ratio)) return fail('STEP_GEOMETRY_DISTANCE_EXCEEDED');
  const echoedOrigin = pair(route.origin), echoedDestination = pair(route.destination);
  if (!echoedOrigin || !echoedDestination) return fail('ENDPOINT_OFFSET_EXCEEDED');
  const fromOffset = Math.max(offset(origin, echoedOrigin), offset(origin, first));
  const toOffset = Math.max(offset(destination, echoedDestination), offset(destination, last));
  const maxEndpoint = Math.max(fromOffset, toOffset);
  if (maxEndpoint > threshold.endpoint_offset_m) {
    const from = fromOffset > threshold.endpoint_offset_m, to = toOffset > threshold.endpoint_offset_m;
    return {ok:false,error:{code:'ENDPOINT_OFFSET_EXCEEDED',offsetSide:from && to ? 'both' : from ? 'origin' : 'destination'}};
  }
  const forwardGeometry = offset(origin, first) + offset(destination, last), reverseGeometry = offset(destination, first) + offset(origin, last);
  const forwardEcho = offset(origin, echoedOrigin) + offset(destination, echoedDestination), reverseEcho = offset(destination, echoedOrigin) + offset(origin, echoedDestination);
  if (forwardGeometry >= reverseGeometry - 0.001 || forwardEcho >= reverseEcho - 0.001) return fail('DIRECTION_MISMATCH');
  return { ok: true, metrics: { selected_path_index: 0, selection_policy: 'first_path_only', distance_m: distance, [ride?'cycling_seconds':'walking_seconds']: duration, step_count: path.steps.length, point_count: pointCount, path_count: route.paths.length, max_endpoint_offset_m: maxEndpoint, max_step_gap_m: maxGap, step_distance_delta_m: Math.abs(sum - distance) } };
}
