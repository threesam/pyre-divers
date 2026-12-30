<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import MotionToggle from '#lib/components/MotionToggle.svelte';
  import { mountFire } from '#lib/page-fx.ts';

  // a one-screen page with the pyre burning under its copy — the 404 and the
  // unsubscribe page. the flame is the homepage's own (mountFire), placed by
  // this section's --b / --flame in app.css. untracked: it reads the pause
  // switch, and re-mounting on a press would put the fire out
  let { children }: { children: Snippet } = $props();
</script>

<main>
  <section class="pyre">
    <canvas
      aria-hidden="true"
      {@attach (c) => untrack(() => mountFire(c, c.parentElement))}
    ></canvas>
    <div class="pyre-copy">
      {@render children()}
    </div>
    <MotionToggle />
  </section>
</main>
