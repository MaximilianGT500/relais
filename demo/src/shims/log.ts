const quiet = () => {}
export const setLevel = quiet
export const logger = () => ({ debug: quiet, info: quiet, warn: quiet, error: quiet })
