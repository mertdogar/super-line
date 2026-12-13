import os

Import("env")

values = {}
path = os.path.join(env.subst("$PROJECT_DIR"), ".env")
if os.path.exists(path):
    with open(path) as file:
        for line in file:
            name, found, value = line.strip().partition("=")
            if found and not name.startswith("#"):
                values[name.strip()] = value.strip()
values.update(os.environ)

for name in ("WIFI_SSID", "WIFI_PASS", "SUPERLINE_HOST", "SUPERLINE_API_KEY"):
    if name in values:
        env.Append(CPPDEFINES=[(name, env.StringifyMacro(values[name]))])
if "SUPERLINE_PORT" in values:
    env.Append(CPPDEFINES=[("SUPERLINE_PORT", values["SUPERLINE_PORT"])])
