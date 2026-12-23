# 解析器

解析器模板通常用于解析存储介质（例如某些网盘）链接来选中所需文件并获取直链，当存储介质网址无法使用简单的正则表达式表达时（例如有多个毫不相关的域名）请创建一个通用解析器模板。

## 外置解析器

当解析逻辑只适用于一个任务时，在任务的 `config.toml` 的 `[template]` 下设置 `resolver = "External"`，并在同一目录添加 `resolver.ts`。外置解析器与模板使用相同的参数、返回类型、超时和重试配置。缺少脚本时任务会报错。

解析器选择顺序如下。

1. 优先使用爬虫返回的 `resolverParameter.entrance`。
2. 否则使用任务配置的 `template.resolver`。这两处都可以指定 `"External"`、`"None"`（直接下载）或解析器模板入口名称。
3. 两者都省略时，按下载地址匹配全局模板。没有匹配项时直接下载。

下面的示例从接口获取直链。请按上游的实际响应调整字段和校验逻辑。

```typescript
import { Err, Ok, Result } from "ts-results";
import { ResolverParameters, ResolverReturned } from "../../src/class";
import { robustGet } from "../../src/network";

export default async function ({
  downloadLink,
}: ResolverParameters): Promise<Result<ResolverReturned, string>> {
  const response = await robustGet(downloadLink, { responseType: "json" });
  if (response.err) return response;

  const data = response.val as { url?: string } | null;
  if (typeof data?.url !== "string" || !data.url.startsWith("https://")) {
    return new Err("Error:Invalid download URL");
  }
  return new Ok({ directLink: data.url });
}
```

实际示例见 `tasks/QQ/resolver.ts`。QQ 的爬虫返回未签名的安装包地址，解析器在下载前调用腾讯的 `GetSign` 接口，避免临时链接在等待制作时过期。

## 典型步骤

1. 使用 `robustGet` 函数获取 URL 页面（对于 `.unwrap()` 的解释见 [Result 类型](./general.md#result-%E7%B1%BB%E5%9E%8B)）然后通过 [cheerio](https://github.com/cheeriojs/cheerio) 挂载页面进行处理（操作方法同 jQuery）

```typescript
let page = (await robustGet(downloadLink)).unwrap();
const $ = cheerio.load(page);
```

或是通过向存储介质 API 接口发送请求获取更多信息

```typescript
let res = (await robustGet(`https://xxx/api?xxx=XXX`)).unwrap();
```

2. 通过 `cd` 和 `fileMatchRegex` 等信息匹配到需要的文件
:::tip
如果任务未指定 `cd`，默认处理策略是遍历全部文件夹然后使用 `fileMatchRegex` 匹配所有文件

如果给定的 `fileMatchRegex` 能匹配到多个文件，默认处理策略是取第一个并输出警告提醒任务作者更新 `regex.download_name`
:::

3. 获取到文件直链后，在结尾将其打包在 `Result` 类型中返回

```typescript
return new Ok({
  directLink: "http://localhost/file.exe",
});
```

## 传入参数

解析器传入参数类型的定义如下：

```typescript
interface ResolverParameters {
  downloadLink: string;
  fileMatchRegex: string;
  scraper_temp?: any;
  cd?: Array<string>;
  password?: string;
}
```

`scraper_temp` 来自任务配置中的同名表。
`cd` 的含义与终端上的 cd 命令相似，依次进入目录并在最终指定的目录内查找文件。
`password` 则用于指定可能需要的存储介质访问密码。
:::tip
当任务给定的 `cd` 或是 `password` 等参数有误时应当立即返回错误（例如 `return new Err("Error:Parameter xxx error")`）而不是尝试忽略此参数，这样便于爬虫模板作者或任务作者调试自己的代码。
:::

## 返回类型

解析器返回类型的定义如下：

```typescript
interface ResolverReturned {
  directLink: string;
}
```
