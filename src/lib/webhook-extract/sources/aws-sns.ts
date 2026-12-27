// AWS SNS HTTP(S) subscription messages.
// Docs: https://docs.aws.amazon.com/sns/latest/dg/http-notification-json.html
//       https://docs.aws.amazon.com/sns/latest/dg/sns-message-and-json-formats.html
import {
  MAX_LIST_ITEMS,
  resolvePath,
  list,
  str,
  lines,
  tags,
  excerpt,
  type AutoSource,
  type Body,
  type AutoResult,
  lookup,
} from "./util";

const SNS_TYPES = ["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"];

// Topic name is the last segment of arn:aws:sns:<region>:<account>:<name>.
function topicName(body: Body): string {
  return str(body, "TopicArn").split(":").pop() || "unknown topic";
}

// CloudWatch alarms publish a JSON document as the SNS Message string.
function parseAlarm(message: string): unknown {
  try {
    return JSON.parse(message);
  } catch {
    return undefined;
  }
}

// "CPUUtilization (InstanceId=i-0abc)". Metric math alarms nest the metric in Trigger.Metrics.
function alarmMetric(alarm: unknown): string {
  const trigger = str(alarm, "Trigger.MetricName")
    ? resolvePath(alarm, "Trigger")
    : list(alarm, "Trigger.Metrics")
        .map((m) => resolvePath(m, "MetricStat.Metric"))
        .find((m) => str(m, "MetricName"));
  const dimensions = list(trigger, "Dimensions")
    .slice(0, MAX_LIST_ITEMS)
    .map((d) => `${str(d, "name")}=${str(d, "value")}`)
    .join(", ");
  return `${str(trigger, "MetricName")}${dimensions ? ` (${dimensions})` : ""}`;
}

const ALARM_PRIORITY: Record<string, number> = { ALARM: 4, OK: 2 };

function awsSns(body: Body): AutoResult {
  const type = str(body, "Type");
  const topic = topicName(body);

  if (type === "SubscriptionConfirmation") {
    return {
      title: `Confirm AWS SNS subscription for ${topic}`,
      message: lines(str(body, "Message"), str(body, "SubscribeURL")),
      priority: 4,
      tags: tags("aws-sns", type.toLowerCase(), topic.toLowerCase()),
    };
  }

  if (type === "UnsubscribeConfirmation") {
    return {
      title: `AWS SNS subscription removed for ${topic}`,
      message: excerpt(str(body, "Message")),
      priority: null,
      tags: tags("aws-sns", type.toLowerCase(), topic.toLowerCase()),
    };
  }

  if (type === "Notification") {
    const alarm = parseAlarm(str(body, "Message"));
    const alarmName = str(alarm, "AlarmName");
    const state = str(alarm, "NewStateValue");
    if (alarmName && state) {
      const region = str(alarm, "Region");
      const metric = alarmMetric(alarm);
      return {
        title: `${alarmName} is ${state}`,
        message: lines(
          excerpt(str(alarm, "AlarmDescription")),
          excerpt(str(alarm, "NewStateReason")),
          metric ? `Metric: ${metric}` : "",
          region ? `Region: ${region}` : ""
        ),
        priority: lookup(ALARM_PRIORITY, state) ?? null,
        tags: tags("aws-sns", type.toLowerCase(), "cloudwatch-alarm", state.toLowerCase(), topic.toLowerCase()),
      };
    }
    return {
      title: str(body, "Subject") || topic,
      message: excerpt(str(body, "Message")),
      priority: null,
      tags: tags("aws-sns", type.toLowerCase(), topic.toLowerCase()),
    };
  }

  return {
    title: `AWS SNS ${type || "message"}`,
    message: "",
    priority: null,
    tags: tags("aws-sns", type.toLowerCase()),
  };
}

export const awsSnsSource: AutoSource = {
  id: "aws-sns",
  detect: (body, headers) =>
    // Raw message delivery: the body is what the user published, not an SNS envelope.
    (Boolean(headers["x-amz-sns-message-type"]) && headers["x-amz-sns-rawdelivery"] !== "true") ||
    (SNS_TYPES.includes(str(body, "Type")) &&
      Boolean(str(body, "TopicArn")) &&
      Boolean(str(body, "MessageId"))),
  extract: (body) => awsSns(body),
};
