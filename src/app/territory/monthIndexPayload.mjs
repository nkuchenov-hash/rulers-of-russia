// The full month index remains the public data contract. The browser payload
// represents the same records by grouping consecutive identical states.
function monthOrdinal(key) {
  if (typeof key !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) return null;
  return Number(key.slice(0, 4))*12 + Number(key.slice(5, 7)) - 1;
}

export function decodeMonthIndex(payload) {
  if (Array.isArray(payload?.months) && payload.months.length) return payload;
  if (payload?.format !== 'month-state-ranges-v1' || !Array.isArray(payload.ranges)) {
    throw new Error('Unknown historical month index format');
  }
  const start = monthOrdinal(payload.minMonth);
  const end = monthOrdinal(payload.maxMonth);
  if (start === null || end === null || end - start + 1 !== payload.monthCount || end < start) {
    throw new Error('Invalid historical month index bounds');
  }
  const months = [];
  for (const {startMonth, endMonth, state} of payload.ranges) {
    const first = monthOrdinal(startMonth);
    const last = monthOrdinal(endMonth);
    if (first === null || last === null || first !== start + months.length ||
      last < first || last > end || !state || typeof state !== 'object' || Array.isArray(state)) {
      throw new Error('Invalid historical month index range');
    }
    for (let ordinal=first; ordinal<=last; ordinal++) {
      const year = String(Math.floor(ordinal/12)).padStart(4, '0');
      const month = String(ordinal%12 + 1).padStart(2, '0');
      months.push({...state,month:`${year}-${month}`});
    }
  }
  if (months.length !== payload.monthCount) throw new Error('Incomplete historical month index ranges');
  const {format, ranges, ...metadata} = payload;
  return {...metadata,months};
}

export async function fetchMonthIndex(base, signal) {
  const root = `${base}/data/history-core/generated`;
  try {
    const response = await fetch(`${root}/month-index-browser.json`,{signal,cache:'force-cache'});
    if (response.ok) return decodeMonthIndex(await response.json());
  } catch (error) {
    if (signal.aborted) throw error;
  }
  const response = await fetch(`${root}/month-index.json`,{signal,cache:'force-cache'});
  if (!response.ok) throw new Error(`History Core month index HTTP ${response.status}`);
  return decodeMonthIndex(await response.json());
}
