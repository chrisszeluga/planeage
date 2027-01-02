(function () {
  const $id = (id) => document.getElementById(id);

  const form = $id('form');
  const flightInput = $id('flightNumber');
  const dateInput = $id('date');
  const errorEl = $id('error');
  const submitBtn = $id('submit');
  const buttonText = $id('buttonText');
  const spinner = $id('spinner');

  const viewSearch = $id('viewSearch');
  const viewResult = $id('viewResult');
  const legsEl = $id('legs');
  const resultHeading = $id('resultHeading');
  const resultStatus = $id('resultStatus');
  const flapsEl = $id('flaps');
  const optionsEl = $id('options');
  const ageNote = $id('ageNote');
  const details = $id('details');
  const recentCard = $id('recent');
  const recentList = $id('recentList');
  const historyCard = $id('history');
  const chart = $id('chart');
  const chartBars = $id('chartBars');
  const chartTip = $id('chartTip');

  const BUTTON_TEXT = buttonText.textContent;
  const FETCH_TIMEOUT_MS = 30000;
  const ERR_UNAVAILABLE =
    'Flight details are unavailable right now. Please try again in a few minutes.';
  let animationToken = 0;
  let chartBar = -1;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function plural(count, unit) {
    return `${count} ${unit}${count === 1 ? '' : 's'}`;
  }

  function localToday() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // Dates arrive as YYYY-MM-DD. Formatting in UTC keeps the day from shifting.
  function formatDate(value, options) {
    const [year, month, day = 1] = value.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
      timeZone: 'UTC',
      ...options,
    });
  }

  function formatTime(departs) {
    const match = String(departs || '').match(/[ T](\d{2}):(\d{2})/);
    if (!match) return '';
    const hour = Number(match[1]);
    return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
  }

  function setError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
    if (message) errorEl.focus({ preventScroll: true });
  }

  function setLoading(isLoading) {
    submitBtn.disabled = isLoading;
    flightInput.disabled = isLoading;
    dateInput.disabled = isLoading;
    form.setAttribute('aria-busy', String(isLoading));
    spinner.hidden = !isLoading;
    buttonText.textContent = isLoading ? 'Looking up…' : BUTTON_TEXT;
  }

  function showSearch() {
    animationToken++;
    viewResult.hidden = true;
    viewSearch.hidden = false;
    setError('');
    setLoading(false);
    flightInput.focus();
  }

  function flapNumber(value, delay, token) {
    const group = el('span', 'flaps__digits');
    [...String(value)].forEach((digit, i) => {
      const flap = el('span', 'flap');
      const inner = el('span', 'flap__inner');
      const text = el('span', 'flap__text', '0');
      inner.append(text);
      flap.append(inner, el('span', 'flap__line'));
      group.append(flap);
      animateFlap(flap, text, Number(digit), delay + i * 150, token);
    });
    return group;
  }

  function animateFlap(flap, text, target, delay, token) {
    let current = 0;
    const step = () => {
      if (token !== animationToken || current >= target) return;
      current++;
      text.textContent = String(current);
      flap.classList.remove('is-flipping');
      requestAnimationFrame(() => flap.classList.add('is-flipping'));
      setTimeout(step, 60);
    };
    setTimeout(step, delay);
  }

  function renderFlaps(low, high) {
    const token = ++animationToken;
    const isRange = high !== low;
    flapsEl.replaceChildren(flapNumber(low, 100, token));
    if (isRange) {
      flapsEl.append(el('span', 'flaps__word', 'to'), flapNumber(high, 300, token));
    }
    flapsEl.append(el('span', 'flaps__word', high === 1 ? 'year' : 'years'));
    flapsEl.classList.toggle('flaps--range', isRange);
    flapsEl.hidden = false;
  }

  function renderTrip(leg, trip) {
    $id('tripRoute').hidden = !routeText(leg);
    $id('fromCode').textContent = leg.from.code;
    $id('fromCity').textContent = leg.from.city || '';
    $id('toCode').textContent = leg.to.code;
    $id('toCity').textContent = leg.to.city || '';
    const day = formatDate(trip.date, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    $id('tripWhen').textContent = [trip.flightNumber, day, formatTime(leg.departs)]
      .filter(Boolean)
      .join(' · ');
  }

  function setDetails(rows) {
    details.replaceChildren(
      ...rows
        .filter(([, value]) => value)
        .map(([label, value]) => {
          const row = el('div', 'detail');
          row.append(el('dt', 'detail__k', label), el('dd', 'detail__v', String(value)));
          return row;
        }),
    );
    details.hidden = !details.childElementCount;
  }

  function routeText(leg) {
    return leg.from.code && leg.to.code ? `${leg.from.code} to ${leg.to.code}` : null;
  }

  function conditionForAge(years) {
    if (years < 5) return 'New aircraft';
    return years < 15 ? 'Mid-life aircraft' : 'Veteran aircraft';
  }

  function renderPlane(plane, unknownAge) {
    const longDate = { year: 'numeric', month: 'short', day: 'numeric' };
    setDetails([
      ['Aircraft', plane.type],
      ['Built', plane.year],
      ['First flight', plane.firstFlight && formatDate(plane.firstFlight, longDate)],
      ['Delivered', plane.delivered && formatDate(plane.delivered, longDate)],
      ['Seats', plane.seats],
      ['Registration', plane.registration],
    ]);

    if (plane.age === null) {
      resultHeading.textContent = 'Age unknown';
      ageNote.textContent = unknownAge;
      return ageNote.textContent;
    }

    resultHeading.textContent = conditionForAge(plane.age);
    renderFlaps(plane.age, plane.age);
    ageNote.textContent = plane.age === 0 ? 'Less than a year old' : '';
    return `Aircraft age: ${plural(plane.age, 'year')}. ${conditionForAge(plane.age)}.`;
  }

  function periodText(months) {
    const month = { month: 'long' };
    const last = formatDate(months[months.length - 1], { ...month, year: 'numeric' });
    return `${formatDate(months[0], month)} to ${last}`;
  }

  function sourceText(leg, hasChart) {
    const { scope, flights, models, model: name, months } = leg.estimate.basis;
    if (scope === 'recent') {
      return `Based on ${plural(flights, 'plane')} used for this flight in the past week.`;
    }
    const period = periodText(months);
    const where = scope === 'route' ? ` from ${routeText(leg)}` : ' in the US';
    const model = {
      one: leg.scheduledType ? ' with this model' : ` on the ${name}`,
      several: ' with the models this flight uses',
      any: '',
    }[models];
    const count = `${flights.toLocaleString('en-US')} ${leg.airline || ''}`.trim();
    const { ages, low, high } = leg.estimate;
    let range = 'About 8 in 10 past flights fell in this range.';
    if (hasChart) range = 'The orange bars cover about 8 in 10 past flights.';
    if (ages[0][0] === low && ages[ages.length - 1][0] === high) {
      range = 'All past flights fell in this range.';
    }
    return `${range} Based on ${count} flights${where}${model}, ${period}.`;
  }

  function scheduleWarning(leg) {
    const { schedule } = leg.estimate;
    if (!schedule || schedule.matched * 2 > schedule.flights) return '';
    const different = schedule.flights - schedule.matched;
    return `The schedule lists this model, but ${different} of the last ${schedule.flights} flights used a different one.`;
  }

  function isPastWeek(date) {
    return Date.now() - Date.parse(date) < 10 * 24 * 60 * 60 * 1000;
  }

  function showBar(index) {
    const column = chartBars.children[index];
    if (!column?.dataset.tip) return;
    hideBar();
    chartBar = index;
    column.classList.add('is-active');
    chartTip.textContent = column.dataset.tip;
    chartTip.hidden = false;
    const center = column.offsetLeft + column.offsetWidth / 2;
    const half = chartTip.offsetWidth / 2;
    chartTip.style.left = `${Math.min(Math.max(center, half), chart.offsetWidth - half)}px`;
  }

  function hideBar() {
    chartBars.children[chartBar]?.classList.remove('is-active');
    chartBar = -1;
    chartTip.hidden = true;
  }

  // Moves to the next bar in that direction, skipping ages with no flights.
  function moveBar(direction) {
    const columns = [...chartBars.children];
    let index = chartBar;
    if (index < 0) index = direction > 0 ? -1 : columns.length;
    do index += direction;
    while (columns[index] && !columns[index].dataset.tip);
    showBar(index);
  }

  // One bar per year of age. Bars inside the likely range are highlighted.
  function renderChart({ ages, low, high }) {
    hideBar();
    const shares = new Map(ages);
    const oldest = ages[ages.length - 1][0];
    const columnCount = Math.max(10, Math.ceil((oldest + 1) / 5) * 5);
    const tallest = Math.max(...shares.values());

    const columns = Array.from({ length: columnCount }, (_, age) => {
      const column = el('div', 'chart__column');
      if (!shares.has(age)) return column;
      const share = shares.get(age);
      const percent = share < 1 ? 'under 1%' : `${Math.round(share)}%`;
      column.dataset.tip = `${plural(age, 'year')} old: ${percent} of past flights`;
      const bar = el('div', 'chart__bar');
      bar.classList.toggle('chart__bar--likely', age >= low && age <= high);
      bar.style.height = `${(share / tallest) * 100}%`;
      column.append(bar);
      column.addEventListener('pointerenter', () => showBar(age));
      return column;
    });
    chartBars.replaceChildren(...columns);

    const step = columnCount > 20 ? 10 : 5;
    const ticks = [];
    for (let age = 0; age < columnCount; age += step) {
      const tick = el('span', 'chart__tick', String(age));
      tick.style.left = `${((age + 0.5) / columnCount) * 100}%`;
      ticks.push(tick);
    }
    $id('chartAxis').replaceChildren(...ticks);

    const [commonAge] = ages.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
    chart.setAttribute(
      'aria-label',
      `Bar chart of plane ages, from ${ages[0][0]} to ${plural(oldest, 'year')} old. The most common age is ${plural(commonAge, 'year')}. Use the arrow keys to read each bar.`,
    );
  }

  function renderHistory(leg, underTen) {
    $id('underTen').textContent = underTen;
    $id('underTen').hidden = !underTen;
    $id('historySource').textContent = sourceText(leg, true);
    historyCard.hidden = false;
    renderChart(leg.estimate);
  }

  function renderRecent(planes, flightYear) {
    if (planes.length) {
      const [{ date }] = planes;
      $id('recentTitle').textContent = isPastWeek(date)
        ? 'Planes on this flight in the past week'
        : `Planes on this flight in ${formatDate(date, { month: 'long' })}`;
    }
    recentList.replaceChildren(
      ...planes.map(({ registration, year, type, date }) => {
        const flown = date ? `, flew ${formatDate(date, { month: 'short', day: 'numeric' })}` : '';
        const age = plural(Math.max(0, flightYear - year), 'year');
        return listRow(registration, type, age, `Built ${year}${flown}`);
      }),
    );
    recentCard.hidden = planes.length === 0;
  }

  function listRow(name, nameNote, value, valueNote) {
    const row = el('li', 'item');
    const left = el('span', 'item__name', name);
    if (nameNote) left.append(el('span', 'item__note', nameNote));
    const right = el('span', 'item__value', value);
    if (valueNote) right.append(el('span', 'item__note', valueNote));
    row.append(left, right);
    return row;
  }

  function rangeText({ low, high }) {
    return low === high ? plural(low, 'year') : `${low} to ${high} years`;
  }

  function howOften({ flown, scheduled }, recent) {
    const sample = isPastWeek(recent[0].date)
      ? `the last ${plural(recent.length, 'flight')}`
      : `${recent.length} recent planes`;
    if (!flown) return `On the schedule, but not in ${sample}`;
    return `${flown} of ${sample}${scheduled ? ', also on the schedule' : ''}`;
  }

  // Used when a flight switches between models and one range would be too wide.
  function renderModelEstimate(leg, waiting) {
    const { likelyModels, basis, recent } = leg.estimate;
    resultHeading.textContent = 'Likely planes and their ages';
    $id('optionsList').replaceChildren(
      ...likelyModels.map((model) =>
        listRow(model.label, howOften(model, recent), rangeText(model)),
      ),
    );
    $id('optionsSource').textContent =
      `Ages cover about 8 in 10 ${leg.airline || 'airline'} flights with each model, ${periodText(basis.months)}.`;
    optionsEl.hidden = false;
    ageNote.textContent = waiting;
    setDetails([]);
    const planes = likelyModels.map(
      (model) => `${model.label}, ${rangeText(model)} old: ${howOften(model, recent)}.`,
    );
    return `Likely planes: ${planes.join(' ')} ${waiting}`;
  }

  function renderEstimate(leg, trip) {
    const { estimate } = leg;
    const isPast = leg.departs && leg.departs.slice(0, 10) < localToday();
    let waiting =
      'No plane is assigned yet. Most assignments appear in the last hour before departure.';
    if (isPast) waiting = 'No tail number was recorded for this flight.';
    if (leg.fromHistory) {
      const month = formatDate(leg.fromHistory, { month: 'long' });
      waiting = `We couldn’t find this flight on that date, so the result is based on the route it flew in ${month}.`;
    }

    if (!estimate) {
      resultHeading.textContent = 'No age yet';
      ageNote.textContent = `${waiting} We don’t have enough past flights to estimate its age.`;
      setDetails([['Scheduled aircraft', leg.scheduledType]]);
      return ageNote.textContent;
    }

    renderRecent(estimate.recent, Number(trip.date.slice(0, 4)));
    if (estimate.likelyModels) return renderModelEstimate(leg, waiting);

    resultHeading.textContent = 'Likely aircraft age';
    renderFlaps(estimate.low, estimate.high);
    // At 0% or 100% the age range already says this.
    const share = estimate.underTenPercent;
    const underTen =
      share > 0 && share < 100 ? `Under 10 years old on ${share}% of past flights` : '';
    // A handful of planes is too few to chart. The list below shows them all.
    const hasChart = estimate.basis.scope !== 'recent' && estimate.ages.length > 2;
    if (hasChart) renderHistory(leg, underTen);
    ageNote.textContent = hasChart ? waiting : `${waiting} ${sourceText(leg, false)}`;

    setDetails([
      ['Scheduled aircraft', leg.scheduledType],
      ['Typical age', plural(estimate.typical, 'year')],
    ]);
    const warning = scheduleWarning(leg);
    if (warning) details.firstElementChild.append(el('dd', 'detail__note', warning));

    return `Likely aircraft age: ${rangeText(estimate)}. ${underTen && `${underTen}. `}${waiting} ${warning}`.trim();
  }

  function clearResult() {
    animationToken++;
    flapsEl.hidden = true;
    optionsEl.hidden = true;
    historyCard.hidden = true;
    recentCard.hidden = true;
  }

  function announce(summary) {
    resultStatus.textContent = '';
    requestAnimationFrame(() => {
      resultStatus.textContent = summary;
    });
  }

  function renderLeg(leg, trip) {
    clearResult();
    renderTrip(leg, trip);
    if (!leg.plane) return announce(renderEstimate(leg, trip));
    const { registration } = leg.plane;
    announce(
      renderPlane(
        leg.plane,
        `${registration} is assigned to this flight, but we couldn’t find the year it was built.`,
      ),
    );
  }

  function renderTailNumber({ tailNumber, plane }) {
    clearResult();
    legsEl.hidden = true;
    $id('tripRoute').hidden = true;
    $id('tripWhen').textContent = `Tail number ${tailNumber}`;
    // The heading already shows the tail number.
    const summary = renderPlane(
      { ...plane, registration: null },
      'We found this plane, but not the year it was built.',
    );
    announce(summary);
  }

  function renderLegButtons(trip) {
    const { legs } = trip;
    const buttons = legs.map((leg, i) => {
      const button = el('button', 'leg', routeText(leg) || `Flight ${i + 1}`);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(i === 0));
      if (leg.departs) button.append(el('span', 'leg__time', formatTime(leg.departs)));
      button.addEventListener('click', () => {
        buttons.forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
        renderLeg(leg, trip);
      });
      return button;
    });
    legsEl.replaceChildren(...buttons);
    legsEl.hidden = legs.length < 2;
  }

  async function lookup() {
    setError('');
    const flightNumber = flightInput.value.trim();
    const date = dateInput.value;
    if (!flightNumber) {
      setError('Enter a flight or tail number.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/check-flight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flightNumber, date }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const data = await response.json();
      if (!data.ok) {
        setLoading(false); // Inputs must be enabled before focus moves.
        setError(data.message || ERR_UNAVAILABLE);
        return;
      }

      if (data.tailNumber) {
        renderTailNumber(data);
      } else {
        renderLegButtons(data);
        renderLeg(data.legs[0], data);
      }
      viewSearch.hidden = true;
      viewResult.hidden = false;
      window.scrollTo(0, 0);
      resultHeading.focus({ preventScroll: true });
    } catch {
      setLoading(false);
      setError(ERR_UNAVAILABLE);
    } finally {
      setLoading(false);
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    lookup();
  });

  // Touch keeps the last tapped bar's label up. A mouse clears it on the way out.
  chartBars.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse') hideBar();
  });
  chart.addEventListener('blur', hideBar);
  chart.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideBar();
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    moveBar(e.key === 'ArrowRight' ? 1 : -1);
  });

  $id('reset').addEventListener('click', () => {
    flightInput.value = '';
    dateInput.value = localToday();
    showSearch();
  });

  dateInput.value = localToday();
  showSearch();
})();
