<!--
    Steps to the previous or next mission of the project, in the order of the
    project's missions table.
-->
<template>
    <crumb-stepper
        noun="Mission"
        :position="position"
        :total="total"
        :previous="previous"
        :next="next"
    />
</template>

<script setup lang="ts">
import CrumbStepper from 'components/common/crumb-stepper.vue';
import { useMissionNeighbours } from 'src/composables/use-mission-neighbours';

const { previous, next, position, total } = useMissionNeighbours();
</script>
