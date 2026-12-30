/** The words of a command line; Docker takes an entrypoint only as a list. */
export const splitCommand = (command: string): string[] =>
    command.split(/\s+/).filter((word) => word !== '');
