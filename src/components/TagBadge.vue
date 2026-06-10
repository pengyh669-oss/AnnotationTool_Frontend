<script setup lang="ts">
import type { LinguisticTag } from '@/types/corpus'

defineProps<{
  tag: LinguisticTag
}>()
</script>

<template>
  <span class="tag-badge" :class="`tag-${tag.type}`" :title="tag.description">
    {{ tag.symbol }}
  </span>
</template>

<style scoped>
.tag-badge {
  max-width: 5.5rem;
  overflow: hidden;
  border-radius: 5px;
  padding: 3px 5px;
  background: #8d96a6;
  color: #fff;
  font-size: 10px;
  font-weight: 760;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
  box-shadow: 0 3px 8px rgb(26 32 44 / 12%);
}

.tag-overlap {
  background: #4dabf7;
}

.tag-latching {
  background: #20c997;
}

.tag-elongation {
  background: #f59f00;
}

.tag-microPause,
.tag-shortPause,
.tag-mediumPause,
.tag-longPause,
.tag-timedPause {
  background: #868e96;
}

.tag-prosody {
  background: #845ef7;
}

.tag-laughter {
  background: #f06595;
}

.tag-nonverbal {
  background: #51cf66;
}

.tag-breathing,
.tag-cutoff {
  background: #15aabf;
}

.tag-uncertain {
  background: #ff922b;
}

.tag-unknown {
  background: #495057;
}
</style>
