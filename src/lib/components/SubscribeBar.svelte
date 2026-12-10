<script lang="ts" module>
  // once per visit, not per mount: episode → home → episode remounts the bar
  let nudged = false;
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { hasJoined, rememberJoined, subscribeFlow } from '#lib/subscribe.ts';

  // the episode page's ask, for readers who came for one episode and aren't
  // on the list. Client-side only: whether this browser already joined lives
  // in localStorage, and a prerendered bar would flash for readers who have.
  let open = $state(false);
  let busy = $state(false);
  let email = $state('');
  let message = $state('');
  let dock: HTMLElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  // phones get one line that opens into the form on a tap: the full bar was
  // ~136px, a sixth of the screen, over the transcript. Wider screens fit the
  // whole form on one line, so they get it straight away.
  let expanded = $state(false);
  // the ask, in one place: the one-liner and the field's label say it
  const ASK = 'get a seat at the next live dive.';
  // the ember pulse when a listener crosses their first quarter (nudge)
  let lit = $state(false);
  // where focus came into the bar from: closing hands it back there
  let back: HTMLElement | null = null;

  onMount(() => {
    open = !hasJoined();
    expanded = matchMedia('(min-width: 37.5rem)').matches;
  });

  // the high-intent moment: the page calls this when `listened` first fires.
  // Once per visit, and only while the bar is still up (dismissed or joined,
  // it stays gone). A glow, nothing more: no size change, no focus taken.
  export function nudge() {
    // hasJoined too: after a signup the bar stays up for its thanks
    if (nudged || !open || hasJoined()) {
      return;
    }
    nudged = true;
    lit = true;
    setTimeout(() => (lit = false), 2400);
    window.umami?.track('seat-nudge');
  }

  async function expand() {
    // the one-liner leaves with focus on it, so the field's focusin comes
    // from nowhere and would wipe where focus first came from; keep it
    const from = back;
    expanded = true;
    await tick();
    // preventScroll: the bar is sticky and inside its own scroll-padding, so
    // a plain focus scrolls the transcript to "reveal" a field already on
    // screen
    input?.focus({ preventScroll: true });
    back = from;
  }

  function onfocusin(e: FocusEvent) {
    const from = e.relatedTarget as HTMLElement | null;
    if (!dock?.contains(from)) {
      back = from;
    }
  }

  function close() {
    // focus in the bar would go with it, to the top of the document. Back
    // where it came from instead, without scrolling a reader who moved on
    if (dock?.contains(document.activeElement)) {
      back?.focus({ preventScroll: true });
    }
    open = false;
  }

  async function join(e: SubmitEvent) {
    e.preventDefault();
    // send is only aria-disabled while it's out: a disabled button drops
    // keyboard focus to the body. So a second press lands here, and stops
    if (busy) {
      return;
    }
    busy = true;
    // cleared first, so a retry that comes back with the same failure is
    // announced again
    message = '';
    const res = await subscribeFlow(email, fetch);
    message = res.message;
    if (res.state === 'joined') {
      rememberJoined();
      // send stays off. The confirmation is up long enough to read (and for a
      // screen reader to say), then the bar goes
      setTimeout(close, 2600);
    } else {
      busy = false;
    }
    // the landing form's event names, so the monday digest counts both;
    // `from` tells them apart
    if (res.state === 'joined' || res.state === 'failed') {
      window.umami?.track(`seat-${res.state}`, { from: 'episode' });
    }
  }
</script>

{#if open}
  <aside
    class="dock"
    aria-label="subscribe"
    bind:this={dock}
    {onfocusin}
    transition:fade={{ duration: 250 }}
  >
    <div class="bar" class:lit>
      {#if !expanded}
        <div class="peek">
          <!-- replaced by the form on a tap, focus going to its field; the
               field's own label is the same words -->
          <button class="open" type="button" onclick={expand}
            >{ASK}&nbsp;<span aria-hidden="true">&rarr;</span></button
          >
          <button class="x" type="button" aria-label="close" onclick={close}
            >×</button
          >
        </div>
      {:else}
        <form novalidate onsubmit={join}>
          <label for="subscribe-email">{ASK}</label>
          <div class="fieldwrap">
            <input
              id="subscribe-email"
              name="email"
              type="email"
              inputmode="email"
              autocomplete="email"
              placeholder="your@email.com"
              aria-describedby="subscribe-msg"
              required
              readonly={busy}
              bind:value={email}
              bind:this={input}
            />
          </div>
          <button class="join" type="submit" aria-disabled={busy}>send</button>
          <button class="x" type="button" aria-label="close" onclick={close}
            >×</button
          >
        </form>
        <!-- in the page from the moment the form opens, before any send: a
           live region has to exist before its message does, or it isn't
           announced -->
        <p id="subscribe-msg" class="msg" role="status">{message}</p>
      {/if}
    </div>
  </aside>
{/if}

<style>
  /* sticky, not fixed: it rides the bottom of the screen but keeps its own
     place at the end of the page, so the transcript's last lines scroll clear
     of it instead of ending under it. The dock is a plain page-colour band:
     text scrolls under the card and mustn't show through or around it, and a
     shadow would follow the card's hand-drawn corners and leave gaps. It
     reaches 1rem past the card to cover the transcript's now-playing rule too,
     which sits in the gutter at 0.75rem + 2px. */
  .dock {
    position: sticky;
    bottom: 0;
    z-index: 1;
    margin: 3rem -1rem 0;
    padding: 0.75rem 1rem calc(0.75rem + env(safe-area-inset-bottom));
    background: #10120a;
  }
  /* the ember card is the landing's .dive */
  .bar {
    container-type: inline-size;
    padding: 0.75rem 1rem;
    border: 1.5px solid #e25822;
    border-radius: 60px 8px 50px 8px / 8px 50px 8px 60px;
  }
  form {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'label x'
      'field send';
    gap: 0.4rem 0.6rem;
    align-items: center;
  }
  label {
    grid-area: label;
    font-size: 0.95rem;
  }
  .fieldwrap {
    grid-area: field;
  }
  /* the landing's ring and slab (app.css), a size down for a bar. The input
     stays at 1rem: any smaller and iOS zooms the page on focus. */
  .fieldwrap input {
    padding: 0.6rem 0.9rem;
  }
  .join {
    grid-area: send;
    font-size: 1rem;
    padding: 0.6rem 1.1rem;
  }
  .x {
    grid-area: x;
    justify-self: end;
    /* a 44px target; the negative margin keeps it from growing the bar */
    width: 2.75rem;
    height: 2.75rem;
    margin: -0.375rem -0.5rem -0.375rem 0;
    padding: 0;
    font: inherit;
    font-size: 1.4rem;
    line-height: 1;
    color: #877d67;
    background: none;
    border: none;
    cursor: pointer;
  }
  @media (hover: hover) {
    .x:hover {
      color: #e7e2da;
    }
  }
  .x:focus-visible {
    outline: 2px solid #f5b942;
    outline-offset: 1px;
  }
  /* collapsed, the 44px button is the height; the card's padding needn't add
     to it */
  .bar:has(.peek) {
    padding-block: 0.15rem;
  }
  /* the nudge: the frame warms and breathes twice. Box-shadow and border
     colour only, so nothing moves */
  .bar.lit {
    border-color: #f5b942;
    animation: ember 1.2s ease-in-out 2;
  }
  @keyframes ember {
    0%,
    100% {
      box-shadow: 0 0 0 0 rgba(245, 185, 66, 0);
    }
    50% {
      box-shadow: 0 0 0 8px rgba(245, 185, 66, 0.45);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bar.lit {
      animation: none;
    }
  }
  .peek {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  /* the label as a 44px button; the arrow says it opens */
  .open {
    flex: 1;
    min-height: 2.75rem;
    padding: 0;
    text-align: left;
    font: inherit;
    font-size: 0.9rem;
    color: #e7e2da;
    background: none;
    border: none;
    cursor: pointer;
  }
  .open span {
    color: #f5b942;
  }
  .open:focus-visible {
    outline: 2px solid #f5b942;
    outline-offset: 2px;
  }
  .msg {
    margin: 0;
    color: #f5b942;
    font-size: 0.9rem;
  }
  /* empty, it takes no room */
  .msg:not(:empty) {
    margin-top: 0.5rem;
  }
  /* anything scrolled into view (a transcript button tabbed to, say) stops
     above the bar instead of under it. ponytail: at normal text sizes the
     bar is at most ~13.5rem (stacked, with a message); at 200% text on a
     phone it's taller than this. Measure it (bind:offsetHeight) if that
     combination ever matters */
  :global(html:has(aside.dock)) {
    scroll-padding-bottom: calc(14rem + env(safe-area-inset-bottom));
  }
  :global(html:has(aside.dock .peek)) {
    scroll-padding-bottom: calc(6rem + env(safe-area-inset-bottom));
  }
  /* laid out by the card's own width in rem, so a zoomed page or a bigger
     text size gets the roomier layout too. Too narrow for the field beside
     send (a zoomed phone): send goes under it */
  @container (max-width: 14rem) {
    form {
      grid-template-areas:
        'label x'
        'field field'
        'send send';
    }
  }
  @container (min-width: 32rem) {
    form {
      grid-template-columns: auto minmax(0, 1fr) auto auto;
      grid-template-areas: 'label field send x';
    }
  }
</style>
