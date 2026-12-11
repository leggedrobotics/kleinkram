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
import { useFileNeighbours } from 'src/composables/use-file-neighbours';

const { previous, next, position, total } = useFileNeighbours();
</script>
