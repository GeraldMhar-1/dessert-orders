// Amounts are saved in the small unit: g, ml or pc. A person may type the
// big unit instead. 1.5 kg means 1500 g, and 2 L means 2000 ml. These helpers
// change what was typed into the saved unit, and show a big amount in its
// big unit, so every page agrees.
(function () {
  const BIG = {
    g: { unit: 'kg', name: 'kilograms', factor: 1000 },
    ml: { unit: 'L', name: 'litres', factor: 1000 }
  };

  function three(value) {
    return Number(Number(value).toFixed(3));
  }

  // The big form of an amount, or null when the amount is small.
  // 1500 g -> { value: 1.5, unit: 'kg' }
  window.amountInBigUnit = function (value, unit) {
    const big = BIG[unit];
    const n = Number(value);
    if (!big || !Number.isFinite(n) || Math.abs(n) < big.factor) return null;
    return { value: three(n / big.factor), unit: big.unit };
  };

  // "1000 g" shows as "1 kg". A small amount stays as it is.
  window.amountText = function (value, unit) {
    const big = window.amountInBigUnit(value, unit);
    if (big) return big.value + ' ' + big.unit;
    return three(value) + ' ' + unit;
  };

  // The two forms, small first, for a form's unit choice.
  window.unitChoices = function (baseUnit) {
    const big = BIG[baseUnit];
    return big
      ? [
          { unit: baseUnit, label: baseUnit },
          { unit: big.unit, label: big.unit }
        ]
      : [{ unit: baseUnit, label: baseUnit }];
  };

  // Change what was typed into the saved unit: 1.5 kg -> 1500 g.
  window.toBaseUnit = function (value, chosenUnit, baseUnit) {
    const big = BIG[baseUnit];
    const n = Number(value);
    if (!Number.isFinite(n)) return NaN;
    if (big && String(chosenUnit).toLowerCase() === big.unit.toLowerCase()) {
      return three(n * big.factor);
    }
    return three(n);
  };

  // A small line under an amount field: what the typed amount means.
  // Returns '' when nothing useful can be said.
  window.amountNote = function (value, chosenUnit, baseUnit) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '';
    const saved = window.toBaseUnit(n, chosenUnit, baseUnit);
    if (String(chosenUnit) === String(baseUnit)) {
      const big = window.amountInBigUnit(saved, baseUnit);
      return big ? 'Saved as ' + three(saved) + ' ' + baseUnit + ' (' + big.value + ' ' + big.unit + ')' : '';
    }
    return 'Saved as ' + three(saved) + ' ' + baseUnit;
  };
})();
