function requireWeight(weight) {
  if (!Number.isFinite(weight) || weight <= 0) throw new RangeError("weight");
}

function rate(weight, express) {
  if (!Number.isFinite(weight) || weight <= 0) throw new RangeError("weight");
  if (express) {
    if (weight <= 1) return 8;
    return 12;
  }
  if (weight <= 1) return 4;
  return 8;
}

function deliveryRate(weight, express) {
  return rate(weight, express);
}

export function postage(weight, express = false) {
  requireWeight(weight);
  return deliveryRate(weight, express);
}
