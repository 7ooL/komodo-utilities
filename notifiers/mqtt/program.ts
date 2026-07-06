import { Types } from "npm:komodo_client";
import { TcpClient } from "jsr:@seriousme/opifex/tcpClient";
import { valToBoolean } from "../../common/utils.ts";

interface MqttConfig {
    url: URL;
    topic: string;
    qos: 0 | 1 | 2;
    retain: boolean;
    username?: string;
    password?: string;
    clientId: string;
}

const DEFAULT_TOPIC = "komodo/events";
const DEFAULT_QOS: 0 | 1 | 2 = 0;
const DEFAULT_RETAIN = false;
const DEFAULT_PROTOCOL_LEVEL = 4; // MQTT 3.1.1

const nonEmptyString = (val: string | undefined): string | undefined => {
    if (val === undefined) {
        return undefined;
    }
    const trimmed = val.trim();
    return trimmed === "" ? undefined : trimmed;
};

const parseQos = (val: string | undefined): 0 | 1 | 2 => {
    if (val === undefined || val.trim() === "") {
        return DEFAULT_QOS;
    }
    const parsed = Number.parseInt(val, 10);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2) {
        throw new Error(
            `Could not parse MQTT_QOS as one of 0, 1, or 2. Received '${val}'`,
        );
    }
    return parsed as 0 | 1 | 2;
};

const parseRetain = (val: string | undefined): boolean => {
    if (val === undefined || val.trim() === "") {
        return DEFAULT_RETAIN;
    }
    const parsed = valToBoolean(val);
    if (parsed === undefined) {
        return DEFAULT_RETAIN;
    }
    return parsed;
};

const parseConfig = (): MqttConfig => {
    const mqttUrl = nonEmptyString(Deno.env.get("MQTT_URL"));
    if (mqttUrl === undefined) {
        throw new Error("MQTT_URL not defined in ENV");
    }

    let url: URL;
    try {
        url = new URL(mqttUrl);
    } catch (e) {
        throw new Error(`MQTT_URL '${mqttUrl}' is not a valid URL`, { cause: e });
    }

    if (
        url.protocol !== "mqtt:" && url.protocol !== "mqtts:" &&
        url.protocol !== "ws:" && url.protocol !== "wss:"
    ) {
        throw new Error(
            `Unsupported MQTT_URL protocol '${url.protocol}'. Use 'mqtt://', 'mqtts://', 'ws://', or 'wss://'`,
        );
    }

    const topic = nonEmptyString(Deno.env.get("MQTT_TOPIC")) ?? DEFAULT_TOPIC;
    const username = nonEmptyString(Deno.env.get("MQTT_USERNAME"));
    const password = nonEmptyString(Deno.env.get("MQTT_PASSWORD"));
    const clientId = nonEmptyString(Deno.env.get("MQTT_CLIENT_ID")) ??
        `komodo-mqtt-${crypto.randomUUID().split("-")[0]}`;

    if ((username === undefined) !== (password === undefined)) {
        throw new Error(
            "MQTT_USERNAME and MQTT_PASSWORD must both be provided when using username/password auth",
        );
    }

    return {
        url,
        topic,
        username,
        password,
        clientId,
        qos: parseQos(Deno.env.get("MQTT_QOS")),
        retain: parseRetain(Deno.env.get("MQTT_RETAIN")),
    };
};

const maskValue = (val: string | undefined): string | undefined => {
    if (val === undefined) {
        return undefined;
    }
    if (val.length <= 3) {
        return "XXX";
    }
    return `XXX...${val.slice(-3)}`;
};

const resolveTemplatePath = (
    obj: Record<string, unknown>,
    path: string,
): string | undefined => {
    const parts = path.split(".").map((x) => x.trim()).filter((x) => x !== "");
    let current: unknown = obj;

    for (const p of parts) {
        if (
            typeof current !== "object" || current === null ||
            !(p in (current as Record<string, unknown>))
        ) {
            return undefined;
        }
        current = (current as Record<string, unknown>)[p];
    }

    if (current === undefined || current === null) {
        return undefined;
    }

    if (typeof current === "string") {
        return current;
    }

    return String(current);
};

const renderTopic = (template: string, alert: Types.Alert): string => {
    return template.replace(/\{([^}]+)\}/g, (_match, token) => {
        const resolved = resolveTemplatePath(
            alert as unknown as Record<string, unknown>,
            token as string,
        );
        return resolved ?? "";
    });
};

const createClient = async (config: MqttConfig): Promise<any> => {
    const client = await (async () => {
        if (config.url.protocol === "ws:" || config.url.protocol === "wss:") {
            const wsModule: any = await import("jsr:@seriousme/opifex/wsClient");
            const WsClientCtor = wsModule.WsClient ?? wsModule.WebSocketClient ??
                wsModule.default;
            if (WsClientCtor === undefined) {
                throw new Error(
                    "Could not find a websocket MQTT client export in @seriousme/opifex/wsClient",
                );
            }
            return new WsClientCtor();
        }
        return new TcpClient();
    })();
    client.autoReconnect = true;
    client.onConnected = () => {
        console.info(`Connected to MQTT broker at ${config.url.toString()}`);
    };
    client.onDisconnected = () => {
        console.warn("Disconnected from MQTT broker");
    };
    client.onReconnecting = () => {
        console.warn("Reconnecting to MQTT broker...");
    };
    client.onError = (err: Error) => {
        console.error("MQTT client error:", err);
    };

    await client.connect({
        url: config.url,
        numberOfRetries: 3,
        options: {
            protocolLevel: DEFAULT_PROTOCOL_LEVEL,
            clientId: config.clientId,
            username: config.username,
            password: config.password,
        },
    });

    return client;
};

const program = async () => {
    let config: MqttConfig;
    try {
        config = parseConfig();
    } catch (e) {
        console.error("MQTT configuration is invalid", e);
        Deno.exit(1);
    }

    console.info(
        "Starting MQTT notifier with config:",
        {
            url: config.url.toString(),
            topic: config.topic,
            qos: config.qos,
            retain: config.retain,
            username: maskValue(config.username),
            password: maskValue(config.password),
            clientId: config.clientId,
        },
    );

    let mqttClient: any;
    try {
        mqttClient = await createClient(config);
    } catch (e) {
        console.error(
            `Failed to establish MQTT connection to '${config.url.toString()}'`,
            e,
        );
        Deno.exit(1);
    }

    const encoder = new TextEncoder();

    return Deno.serve({ port: 7000 }, async (req) => {
        if (req.method !== "POST") {
            return new Response("Method Not Allowed", { status: 405 });
        }

        let alert: Types.Alert;
        try {
            alert = await req.json();
        } catch (e) {
            console.error("Received malformed JSON payload", e);
            return new Response("Malformed JSON payload", { status: 400 });
        }

        const topic = renderTopic(config.topic, alert);
        if (topic.trim() === "") {
            console.error(
                `Resolved MQTT topic is empty (template: '${config.topic}')`,
            );
            return new Response("Resolved MQTT topic is empty", { status: 500 });
        }

        const payload = JSON.stringify(alert);

        try {
            await mqttClient.publish({
                topic,
                payload: encoder.encode(payload),
                qos: config.qos,
                retain: config.retain,
            });
            console.info(
                `Published alert to MQTT topic '${topic}' (qos=${config.qos}, retain=${config.retain})`,
            );
        } catch (e) {
            console.error(`Failed publishing alert to MQTT topic '${topic}'`, e);
            return new Response("Failed to publish alert to MQTT", { status: 502 });
        }

        return new Response();
    });
};

export { program };
