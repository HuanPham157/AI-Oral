// MediaPipe loads this script after its WASM loader and before creating the module.
(() => {
  const createModule = self.ModuleFactory;
  self.ModuleFactory = (options) => {
    const printError = options.printErr ?? console.error.bind(console);
    return createModule({
      ...options,
      printErr(message) {
        if (message === 'INFO: Created TensorFlow Lite XNNPACK delegate for CPU.') {
          console.info(message);
          return;
        }
        printError(message);
      },
    });
  };
})();
