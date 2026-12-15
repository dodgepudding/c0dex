import koffi from 'koffi';

/** Runs in Electron's main process so macOS grants and actual execution have the same identity. */
export function loadMacControl(file: string): (args: Record<string,unknown>) => any {
  const library = koffi.load(file);
  const call = library.func('char *! c0dex_control(const char *input)');
  return args => {
    const result = JSON.parse(call(JSON.stringify(args)));
    if (result.error) throw new Error(result.error);
    return result;
  };
}
