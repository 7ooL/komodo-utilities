A [Komodo](https://komo.do/) [Alerter](https://komo.do/docs/resources#alerter)
client for publishing native Komodo alert payloads to MQTT.

This notifier is intentionally a thin transport layer:

- Receives Komodo webhook JSON over HTTP (`:7000`)
- Publishes the payload to MQTT unchanged (JSON serialization only)
- Returns HTTP errors when parsing/publishing fails

Uses [`@seriousme/opifex`](https://jsr.io/@seriousme/opifex) as the MQTT client.

# Building

Run from the repository top-level folder:

```shell
docker build -t komodo-mqtt-alerter -f notifiers/mqtt/Dockerfile .
```

# Environment Variables

- `MQTT_URL` (required): Broker URL
  - Examples: `mqtt://broker:1883`, `mqtts://broker:8883`, `ws://broker:9001`, `wss://broker:9002`
- `MQTT_TOPIC` (optional): Topic or topic template (default: `komodo/events`)
  - Example template: `komodo/events/{data.type}`
- `MQTT_USERNAME` (optional): Username for broker auth
- `MQTT_PASSWORD` (optional): Password for broker auth
- `MQTT_CLIENT_ID` (optional): MQTT client id (default: generated)
- `MQTT_QOS` (optional): `0`, `1`, or `2` (default: `0`)
- `MQTT_RETAIN` (optional): `true/false` or `1/0` (default: `false`)

# Example Docker Run

```shell
docker run --rm -p 7000:7000 ^
  -e MQTT_URL=mqtt://broker:1883 ^
  -e MQTT_TOPIC=komodo/events ^
  -e MQTT_QOS=1 ^
  -e MQTT_RETAIN=false ^
  komodo-mqtt-alerter
```

# Example Docker Compose

```yaml
services:
  komodo-mqtt-alerter:
    image: komodo-mqtt-alerter:latest
    build:
      context: .
      dockerfile: notifiers/mqtt/Dockerfile
    environment:
      MQTT_URL: mqtt://mosquitto:1883
      MQTT_TOPIC: komodo/events/{data.type}
      MQTT_QOS: "1"
      MQTT_RETAIN: "false"
      MQTT_USERNAME: ""
      MQTT_PASSWORD: ""
    ports:
      - "7000:7000"
    restart: unless-stopped
```

# Komodo Configuration

Create an Alerter in Komodo that posts alerts to:

`http://<mqtt-notifier-host>:7000`

No additional payload mapping is required.

# Example MQTT Broker Setup

For Mosquitto:

```conf
listener 1883
allow_anonymous true
```

Then test subscription:

```shell
mosquitto_sub -h 127.0.0.1 -p 1883 -t "komodo/events/#" -v
```

# Example MQTT Explorer Output

Topic:

`komodo/events/ServerUnreachable`

Payload:

```json
{
  "_id": { "$oid": "6a4bb71d37b9440d87f03ae1" },
  "data": {
    "type": "ServerUnreachable",
    "data": {
      "id": "abc123",
      "name": "management-lxc"
    }
  },
  "level": "OK",
  "resolved": true,
  "target": {
    "id": "srv-01",
    "type": "Server"
  },
  "ts": 1783346970000
}
```
