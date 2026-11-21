import {Router, defineService, registerService} from "#lib/index.js";

const router = Router();

router.GET("/echo/[type]/[...params]", ({params}) => {
    return new Response(params.params);
})

router.GET("/", () => {
    return new Response("pong");
})

const service = defineService({
    name: "ping",
    route: router,
});

export type PingService = typeof service;

export default registerService(service, import.meta).finally(() => console.log("[Service]", `[${service.name}]`, 'Loaded'));
