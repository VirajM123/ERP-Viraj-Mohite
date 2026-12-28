const roundCents = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error("Amount must be a valid finite number.");
  if (number === 0) return 0;
  const sign = number < 0 ? -1 : 1;
  const absolute = Math.abs(number);
  const cents = Math.round((absolute + Number.EPSILON) * 100);
  return sign * cents;
};

export const roundMoney = (value) => roundCents(value) / 100;

export const nearestWholeRupee = (value) => {
  const cents = roundCents(value);
  if (!cents) return 0;
  const sign = cents < 0 ? -1 : 1;
  const absoluteCents = Math.abs(cents);
  const rupeeCents = 100;
  const wholeRupees = Math.floor(absoluteCents / rupeeCents);
  const remainder = absoluteCents - wholeRupees * rupeeCents;
  const nearestRupees = wholeRupees + (remainder >= 50 ? 1 : 0);
  return sign * nearestRupees;
};

export const wholeRupeeRounding = (amount, entered = 0) => {
  const baseCents = roundCents(amount);
  const givenCents = roundCents(entered || 0);
  if (givenCents && Math.abs(givenCents) < 100) {
    const combinedCents = baseCents + givenCents;
    if (combinedCents % 100 === 0) return givenCents / 100;
  }
  const whole = nearestWholeRupee(baseCents / 100);
  if (!whole) return 0;
  const differenceCents = whole * 100 - baseCents;
  if (differenceCents === 0) return 0;
  return differenceCents / 100;
};
