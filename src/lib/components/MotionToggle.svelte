<script lang="ts">
  // stops the whirlpool, the fire and the swimmers (WCAG 2.2.2). one switch,
  // shown on each moving screen. hidden when the computer already asks for
  // less motion: nothing is moving then.
  import { motion } from '#lib/motion.svelte.ts';
</script>

<button type="button" class="motion" onclick={motion.toggle}>
  {motion.paused ? 'play motion' : 'pause motion'}
</button>
