// cadmpeg off the page's own thread: cadmpeg-room.js is the page's side.

import { readable } from '../core/errors.js';
import { cadmpeg, cadmpegLike } from './cadmpeg.js';

let module = null;

onmessage = async ({ data: { id, name, like, what, given } }) => {
    try {
        module ||= like ? cadmpegLike(like) : await cadmpeg(name);
        const answer = what ? module[what](...given) : null;
        const lists = [answer, ...Object.values(answer || {})].map((one) => (ArrayBuffer.isView(one) ? one.buffer : one)).filter((one) => one instanceof ArrayBuffer);
        postMessage({ id, answer }, [...new Set(lists)]);
    } catch (error) {
        postMessage({ id, error: readable(error).message });
    }
};
