import { splitCommand } from '../src/actions/helper/split-command';

describe('Split command', () => {
    test('should split an entrypoint into its words', () => {
        expect(splitCommand('python3  /main.py --fast')).toEqual([
            'python3',
            '/main.py',
            '--fast',
        ]);
    });

    test('if the entrypoint is blank, should return no words', () => {
        expect(splitCommand('  ')).toEqual([]);
    });
});
