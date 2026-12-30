// the "pause motion" switch. not remembered between visits: someone diving in
// from threesam.com needs the arrival to run, or its veil never lifts.
class Motion {
  paused = $state(false);

  toggle = () => {
    this.paused = !this.paused;
    // css animations hold on the class, the sea's worker on the event
    document.documentElement.classList.toggle('held', this.paused);
    dispatchEvent(new Event('motion'));
  };
}

export const motion = new Motion();
