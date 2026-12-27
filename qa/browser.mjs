import {chromium} from 'playwright'
export {chromium}
export const chrome = process.env.CHROME_PATH || chromium.executablePath()
