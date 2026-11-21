import 'virtual:service-manager'; // Registers every service matched by the serviceManager() Vite plugin
import type {Handle} from "@sveltejs/kit/hooks"
export const handle: Handle = ({event, resolve}) => resolve(event)
