#!/bin/bash
# MOSS-Live 启动脚本
# 用法: start.sh <MOSS_API_KEY>
# 幂等：已在运行则直接返回；否则启动并等待就绪。
# 输出最后一行：READY <token>  或  FAIL <reason>

LOG=/tmp/moss-live.log
KEY="$1"
ADVISOR_KEY="$2"

# 已在运行？(端口检测)
if (exec 3<>/dev/tcp/127.0.0.1/17860) 2>/dev/null; then
    exec 3<&- 2>/dev/null
    TOKEN=$(grep -o 'Open http://[^#]*#[0-9a-f]*' "$LOG" 2>/dev/null | tail -1 | sed 's/.*#//')
    echo "READY $TOKEN"
    exit 0
fi

if [ -z "$KEY" ]; then
    echo "FAIL no-key"
    exit 2
fi

cd "/mnt/f/moss-live" || { echo "FAIL cd-failed"; exit 1; }

export MOSS_API_KEY="$KEY"
[ -n "$ADVISOR_KEY" ] && export DEEPSEEK_API_KEY="$ADVISOR_KEY"
unset KEY ADVISOR_KEY

rm -f "$LOG"

setsid nohup node app/serve.mjs > "$LOG" 2>&1 < /dev/null &

for i in $(seq 1 80); do
    if grep -q "Open http" "$LOG" 2>/dev/null; then
        TOKEN=$(grep -o 'Open http://[^#]*#[0-9a-f]*' "$LOG" | tail -1 | sed 's/.*#//')
        echo "READY $TOKEN"
        exit 0
    fi
    sleep 0.5
done

echo "FAIL timeout"
exit 3
