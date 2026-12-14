<!--
    Steps to the previous or next file of the mission, in the order and with
    the filters of the mission's files table.
-->
<template>
    <crumb-stepper
        noun="File"
        :position="position"
        :total="total"
        :previous="previous"
        :next="next"
    />
</template>

<script setup lang="ts">
import CrumbStepper from 'components/common/crumb-stepper.vue';
import { useFileNeighbors } from 'src/composables/use-file-neighbors';

const { previous, next, position, total } = useFileNeighbors();
</script>
