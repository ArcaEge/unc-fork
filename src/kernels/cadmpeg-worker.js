// cadmpeg off the page's own thread: cadmpeg-room.js is the page's side.

import { readable } from '../core/errors.js';
import { cadmpeg } from './cadmpeg.js';

let module = null;

onmessage = async ({ data: { id, name, what, given } }) => {
    try {
        module ||= await cadmpeg(name);
        const answer = module[what](...given);
        const lists = [answer, ...Object.values(answer || {})].filter((one) => ArrayBuffer.isView(one)).map((one) => one.buffer);
        postMessage({ id, answer }, [...new Set(lists)]);
    } catch (error) {
        postMessage({ id, error: readable(error).message });
    }
};
