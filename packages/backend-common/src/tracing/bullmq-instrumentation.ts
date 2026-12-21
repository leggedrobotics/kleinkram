import {
    InstrumentationBase,
    InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
    type Add,
    type AddBulk,
    wrapAdd,
    wrapAddBulk,
} from './bullmq-trace-context';

interface BullMqModule {
    Queue: { prototype: { add: Add; addBulk: AddBulk } };
}

/**
 * Traces every `add` and `addBulk` on a BullMQ queue as a PRODUCER span and
 * stores its context with the job, see `bullmq-trace-context.ts`. Patching the
 * BullMQ module covers every queue of the process, including the ones created
 * by `@nestjs/bullmq`.
 */
export class BullMqProducerInstrumentation extends InstrumentationBase {
    constructor() {
        super('@kleinkram/bullmq-producer', '1.0.0', {});
    }

    protected init(): InstrumentationNodeModuleDefinition {
        return new InstrumentationNodeModuleDefinition(
            'bullmq',
            ['>=5 <7'],
            (moduleExports: BullMqModule) => {
                this._wrap(moduleExports.Queue.prototype, 'add', wrapAdd);
                this._wrap(
                    moduleExports.Queue.prototype,
                    'addBulk',
                    wrapAddBulk,
                );
                return moduleExports;
            },
            (moduleExports: BullMqModule) => {
                this._unwrap(moduleExports.Queue.prototype, 'add');
                this._unwrap(moduleExports.Queue.prototype, 'addBulk');
            },
        );
    }
}
