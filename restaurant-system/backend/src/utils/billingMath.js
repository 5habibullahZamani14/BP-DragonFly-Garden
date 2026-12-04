const toCents = (amount) => Math.round(Number(amount) * 100);

const calculateBillFromCents = (subtotalCents, serviceChargeRate = 0, vatRate = 0) => {
  const subtotal = Math.max(0, Math.round(Number(subtotalCents) || 0));
  const serviceRate = Number.isFinite(Number(serviceChargeRate)) ? Number(serviceChargeRate) : 0;
  const taxRate = Number.isFinite(Number(vatRate)) ? Number(vatRate) : 0;
  const serviceChargeCents = Math.round(subtotal * serviceRate);
  const vatCents = Math.round((subtotal + serviceChargeCents) * taxRate);
  const unroundedTotalCents = subtotal + serviceChargeCents + vatCents;
  const totalCents = Math.round(unroundedTotalCents / 5) * 5;

  return {
    subtotalCents: subtotal,
    serviceChargeCents,
    vatCents,
    roundingCents: totalCents - unroundedTotalCents,
    totalCents,
  };
};

module.exports = { toCents, calculateBillFromCents };
