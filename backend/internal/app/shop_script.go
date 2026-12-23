package app

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"yingce/backend/internal/commerceproduction"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/viraldirector"
)

//go:embed studio_skills/*/*.md
var shopScriptSkillFiles embed.FS

const (
	// CommerceVideoKnowledgeOverridesKey stores admin enable/disable/content overrides
	// for the video replication agent in system_settings.
	CommerceVideoKnowledgeOverridesKey = "commerce_video_knowledge_overrides"
	// CommerceShopScriptKnowledgeOverridesKey stores admin enable/disable/content overrides
	// for commerce script skills and director methods in system_settings.
	CommerceShopScriptKnowledgeOverridesKey = "commerce_shop_script_knowledge_overrides"

	ShopScriptModeGenerate   = "generate"
	ShopScriptModePolishShot = "polish_shot"

	ShopScriptStatusDraft     = "draft"
	ShopScriptStatusGenerated = "generated"

	shopScriptSceneGenerate      = "shop_script_generate"
	shopScriptScenePolish        = "shop_script_polish"
	shopScriptDefaultMaxTokens   = 4096
	shopScriptPolishMaxTokens    = 1536
	shopScriptMaxAllowedTokens   = 16384
	shopScriptDefaultDurationSec = 30
	shopScriptMaxDurationSec     = 600
	shopScriptMaxShots           = 120
	shopScriptMaxTitleRunes      = 200
	shopScriptMaxNameRunes       = 120
	shopScriptMaxToneRunes       = 160
	shopScriptMaxPersonaRunes    = 4000
	shopScriptMaxJSONBytes       = 512 << 10
	shopScriptGenerateTimeout    = 3 * time.Minute
)

// ShopScriptSkill describes an embedded commerce script skill loaded from studio_skills/.
type ShopScriptSkill struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Description  string `json:"description"`
	Instructions string `json:"instructions"`
	Enabled      bool   `json:"enabled"`
	Customized   bool   `json:"customized,omitempty"`
}

// ShopScriptDirectorMethod describes one of the 16 canonical commerce directing methods.
type ShopScriptDirectorMethod struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Label        string   `json:"label"`
	Opening      string   `json:"opening"`
	Proof        string   `json:"proof"`
	Finish       string   `json:"finish"`
	Avoid        string   `json:"avoid"`
	Instructions string   `json:"instructions"`
	Formats      []string `json:"formats,omitempty"`
	Enabled      bool     `json:"enabled"`
	Customized   bool     `json:"customized,omitempty"`
}

// ShopScriptFormatSummary exposes viraldirector creation format metadata alongside the catalog.
type ShopScriptFormatSummary struct {
	ID       string   `json:"id"`
	Scene    string   `json:"scene"`
	Label    string   `json:"label"`
	Goal     string   `json:"goal"`
	Evidence string   `json:"evidence"`
	Angles   []string `json:"angles"`
}

// ShopScriptCatalog is returned by GET /api/shop/script/catalog.
type ShopScriptCatalog struct {
	Skills               []ShopScriptSkill          `json:"skills"`
	DirectorMethods      []ShopScriptDirectorMethod `json:"directorMethods"`
	Formats              []ShopScriptFormatSummary  `json:"formats,omitempty"`
	TotalSkills          int                        `json:"totalSkills"`
	TotalDirectorMethods int                        `json:"totalDirectorMethods"`
}

// ShopScriptKnowledgeOverrides is the system_settings JSON schema for
// commerce_video_knowledge_overrides.
type ShopScriptKnowledgeOverrides struct {
	DisabledSkills          []string                               `json:"disabledSkills,omitempty"`
	DisabledDirectorMethods []string                               `json:"disabledDirectorMethods,omitempty"`
	Skills                  map[string]ShopScriptKnowledgeOverride `json:"skills,omitempty"`
	DirectorMethods         map[string]ShopScriptKnowledgeOverride `json:"directorMethods,omitempty"`
}

// ShopScriptKnowledgeOverride customizes a single skill or director method.
type ShopScriptKnowledgeOverride struct {
	Enabled *bool  `json:"enabled,omitempty"`
	Content string `json:"content,omitempty"`
}

// ShopScriptCharacterInput carries validated create/update fields for a host character.
type ShopScriptCharacterInput struct {
	Name             string `json:"name"`
	Persona          string `json:"persona"`
	Tone             string `json:"tone"`
	AvatarResourceID string `json:"avatarResourceId"`
	VoiceID          string `json:"voiceId"`
	MetadataJSON     string `json:"metadataJson"`
}

// ShopScriptCharacterSnapshot freezes a character's text persona on a script project
// so deleting the character never breaks or alters historical scripts.
type ShopScriptCharacterSnapshot struct {
	ID               string `json:"id,omitempty"`
	Name             string `json:"name,omitempty"`
	Persona          string `json:"persona,omitempty"`
	Tone             string `json:"tone,omitempty"`
	AvatarResourceID string `json:"avatarResourceId,omitempty"`
	VoiceID          string `json:"voiceId,omitempty"`
}

// ShopScriptProductInfo describes the confirmed product facts fed into script generation.
type ShopScriptProductInfo struct {
	Name           string   `json:"name,omitempty"`
	Category       string   `json:"category,omitempty"`
	SellingPoints  []string `json:"sellingPoints,omitempty"`
	TargetAudience string   `json:"targetAudience,omitempty"`
	PriceOrPromo   string   `json:"priceOrPromo,omitempty"`
	Scene          string   `json:"scene,omitempty"`
	Notes          string   `json:"notes,omitempty"`
	RawText        string   `json:"rawText,omitempty"`
}

// ShopScriptShot represents a single structured shot inside shots_json.
type ShopScriptShot struct {
	Index        int     `json:"index"`
	Title        string  `json:"title,omitempty"`
	DurationSec  float64 `json:"durationSec"`
	ShotSize     string  `json:"shotSize,omitempty"`
	Camera       string  `json:"camera,omitempty"`
	Scene        string  `json:"scene,omitempty"`
	Visual       string  `json:"visual,omitempty"`
	Action       string  `json:"action,omitempty"`
	Dialogue     string  `json:"dialogue,omitempty"`
	Audio        string  `json:"audio,omitempty"`
	ProductFocus string  `json:"productFocus,omitempty"`
	Transition   string  `json:"transition,omitempty"`
	Notes        string  `json:"notes,omitempty"`
}

// ShopScriptProjectInput carries create/update fields for a script project.
type ShopScriptProjectInput struct {
	Title                 string                 `json:"title"`
	ProductInfo           *ShopScriptProductInfo `json:"productInfo,omitempty"`
	ProductInfoJSON       string                 `json:"productInfoJson,omitempty"`
	DirectorMethod        string                 `json:"directorMethod,omitempty"`
	SelectedSkillIDs      []string               `json:"selectedSkillIds,omitempty"`
	SelectedSkillsJSON    string                 `json:"selectedSkillsJson,omitempty"`
	CharacterID           string                 `json:"characterId,omitempty"`
	CharacterSnapshotJSON string                 `json:"characterSnapshotJson,omitempty"`
	Shots                 []ShopScriptShot       `json:"shots,omitempty"`
	ShotsJSON             string                 `json:"shotsJson,omitempty"`
	Status                string                 `json:"status,omitempty"`
}

// ShopScriptProjectListResult wraps paginated script projects.
type ShopScriptProjectListResult struct {
	Items    []model.ShopScriptProject `json:"items"`
	Total    int64                     `json:"total"`
	Page     int                       `json:"page"`
	PageSize int                       `json:"pageSize"`
}

// ShopScriptTokenUsage summarizes token accounting for a script generation call.
type ShopScriptTokenUsage struct {
	InputTokens        int64 `json:"inputTokens"`
	OutputTokens       int64 `json:"outputTokens"`
	CachedTokens       int64 `json:"cachedTokens,omitempty"`
	CacheWriteTokens   int64 `json:"cacheWriteTokens,omitempty"`
	ChargedMicrocredit int64 `json:"chargedMicrocredits"`
	RefundMicrocredit  int64 `json:"refundedMicrocredits"`
	ReservedMicrocred  int64 `json:"reservedMicrocredits"`
}

// ShopScriptGenerateRequest configures synchronous or SSE script generation and single-shot polish.
type ShopScriptGenerateRequest struct {
	ProjectID         string                `json:"projectId,omitempty"`
	Title             string                `json:"title,omitempty"`
	Mode              string                `json:"mode,omitempty"` // generate | polish_shot
	ShotIndex         *int                  `json:"shotIndex,omitempty"`
	Instruction       string                `json:"instruction,omitempty"`
	ProductInfo       ShopScriptProductInfo `json:"productInfo,omitempty"`
	ProductInfoJSON   string                `json:"productInfoJson,omitempty"`
	DirectorMethod    string                `json:"directorMethod,omitempty"`
	Format            string                `json:"format,omitempty"`
	SelectedSkillIDs  *[]string             `json:"selectedSkillIds,omitempty"`
	CharacterID       *string               `json:"characterId,omitempty"`
	ClearCharacter    bool                  `json:"clearCharacter,omitempty"`
	Shots             []ShopScriptShot      `json:"shots,omitempty"`
	TargetDurationSec int                   `json:"targetDurationSec,omitempty"`
	AspectRatio       string                `json:"aspectRatio,omitempty"`
	Language          string                `json:"language,omitempty"`
	LogicalModelID    string                `json:"logicalModelId,omitempty"`
	ChannelModelID    string                `json:"channelModelId,omitempty"`
	MaxOutputTokens   int                   `json:"maxOutputTokens,omitempty"`
	IdempotencyKey    string                `json:"idempotencyKey,omitempty"`
}

// ShopScriptGenerateResult is returned on completion of generate / polish_shot.
type ShopScriptGenerateResult struct {
	Project          *model.ShopScriptProject `json:"project"`
	Shots            []ShopScriptShot         `json:"shots"`
	PolishedShot     *ShopScriptShot          `json:"polishedShot,omitempty"`
	ShotIndex        *int                     `json:"shotIndex,omitempty"`
	UsedSkills       []string                 `json:"usedSkills"`
	IgnoredSkills    []string                 `json:"ignoredSkills,omitempty"`
	DirectorMethod   string                   `json:"directorMethod,omitempty"`
	TotalDurationSec int                      `json:"totalDurationSec"`
	BillingOrderID   string                   `json:"billingOrderId,omitempty"`
	Usage            ShopScriptTokenUsage     `json:"usage"`
}

// ShopScriptStreamEvent represents a single SSE event emitted by StreamShopScript.
type ShopScriptStreamEvent struct {
	Event string `json:"event"`
	Data  any    `json:"data"`
}

type shopScriptDirectorSpec struct {
	id      string
	label   string
	opening string
	proof   string
	finish  string
	avoid   string
	formats []string
}

// 16 canonical commerce director methods aligned with viraldirector.Formats.
var builtinShopScriptDirectorMethods = []shopScriptDirectorSpec{
	{id: "drama-ad", label: "剧情广告", opening: "人物已在做事却被具体障碍打断，先拍手上的窘境再反打对方误解", proof: "同一物件前后两次出现，第二次近景交代刚才看漏的用法，让质疑者先看再跟着做", finish: "让原本拒绝的人主动把商品留在手边，用首句的另一层意思落包袱", avoid: "删掉与购买动机无关的追逐、苦情身世和临时救星", formats: []string{viraldirector.DramaCommerceFormat, "emotion", "sitcom", "dialogue", "placement"}},
	{id: "douyin-viral", label: "抖音爆款", opening: "先给反常动作或不寻常的选择，把原因藏在商品使用细节里", proof: "顺着人物视线推近补全开场缺失的因果，再切回同一机位看变化", finish: "观众能用刚看到的细节猜到最后一个动作，实际选择再偏半步", avoid: "不捏造销量、平台排名或围观口碑", formats: []string{"twist", "suspense"}},
	{id: "cross-border", label: "跨境电商", opening: "用目标市场常见场景和具体使用疑问入题", proof: "保持原包装和单位，正面展示部件与手的相对位置，动作完成再讲本地表达", finish: "用当地自然短句提示核对规格或适配对象", avoid: "不臆造认证、汇率、包税、插头兼容或配送承诺", formats: nil},
	{id: "creator-talking", label: "达人口播", opening: "一边动手一边说出观众最担心的一件事，视线先落物再看镜头", proof: "口播一句配一个能看清的证据，关键接触瞬间停口，替潜在买家追问一次", finish: "用适合谁和需要核对什么收尾，手中保留结果", avoid: "不编亲测天数、用户证言和体验数据", formats: []string{"talking-sell"}},
	{id: "unboxing", label: "开箱体验", opening: "用第一眼最值得检查的细节引出拆封理由", proof: "外箱、开启处、取出、首次使用按实物次序拍，手离开后留出看清轮廓的时间", finish: "把首次使用结果放回原先的问题中", avoid: "无包装素材从商品本体拍起，不虚构随箱清单、配件或赠品", formats: nil},
	{id: "brand-tvc", label: "品牌TVC", opening: "选一条可认出的轮廓或声音动机，让它在人的动作里出现", proof: "用相同运动方向或形状匹配连接环境、材质和使用者，高光只扫过真实表面", finish: "回到首镜构图，实物自然留在使用位置，声音动机落回原调", avoid: "不编品牌年代或把空镜当成产品价值", formats: []string{"brand-manifesto", "brand-story", "brand-concept"}},
	{id: "ai-visual", label: "AI炫酷视觉", opening: "从商品真实轮廓取一条线，沿线进入想象空间", proof: "用遮挡或同形匹配进行一次视觉变化，参照物恢复正常比例后展示一个真实动作", finish: "相同轮廓接回实拍，奇观的原因落在可见设计上", avoid: "效果限于环境或比喻，不改变实体结构、包装和运行机理", formats: nil},
	{id: "editorial-quality", label: "质感大片", opening: "掠射光露出一处边缘，焦点从环境移至主体", proof: "固定色温和比例，局部纹理接手部触碰，再退到可辨全貌并给出尺寸参照", finish: "同角度复现最有辨识度的细节，收在真实使用姿态", avoid: "反光不遮标识，不能从纹理猜材质等级", formats: nil},
	{id: "fashion-tryon", label: "穿搭试用", opening: "从一个具体场合的搭配难题切入，先见整体比例", proof: "机位和焦距不变，走两步或抬臂，特写实际褶皱、闭合或垂坠，再看侧面轮廓", finish: "回到全身，完成符合使用场合的选择", avoid: "不修身形作对比，不臆测尺码、成分或保暖等级", formats: nil},
	{id: "lifestyle-seed", label: "生活种草", opening: "让观众看见日常动线被什么打断", proof: "以使用者视角跟完取用、接触、归位，保留环境声和轻微反应，前后用同一空间参照", finish: "人物顺手继续开头没完成的事，留下一处真实便利", avoid: "不用凭空出现的好评或刻意全家欢呼", formats: []string{"scene-seed", "lifestyle"}},
	{id: "social-creative", label: "社媒创意", opening: "邀请观众在两个可见选项间做一次判断", proof: "固定构图只改变一个变量，提前埋下答案的局部线索，动作落点接节拍", finish: "重复第一帧并补足被遮住的答案，留一个具体选择题", avoid: "不假造热门评论或诱导性奖励", formats: []string{"creative-planning"}},
	{id: "talking-seed", label: "口播种草", opening: "先点明人群与使用场合，一句话只提一项疑虑", proof: "说到疑问立刻切对应部位，边示范边解释，不用笼统感叹替代体验", finish: "给一个有边界的选用建议，提醒查看相关细节", avoid: "不虚构购买经历或贬低未验证的竞品", formats: []string{"promo"}},
	{id: "effect-proof", label: "效果实证", opening: "把待验证的问题和初始状态放在同一画面", proof: "保留机位、条件、物件和操作次序，关键接触点不断切；无实测材料改拍结构与普通使用", finish: "定在可观察结果，标明只对这次观察负责", avoid: "不模拟极限测试、伪造读数、时间或前后效果", formats: []string{"pain-solve", "demo"}},
	{id: "science-commerce", label: "科普带货", opening: "以一个看得见的细节提出选择疑问", proof: "圈出可见部位，放大连接或接触位置，按同款演示解释动作，用日常使用检验是否听懂", finish: "回到原问题，用顾客能复述的一句话指出选择依据", avoid: "不臆造内部结构、分子动画、检测结论或绝对功效", formats: nil},
	{id: "store-visit", label: "到店", opening: "从客户进店前最想确认的一个问题开始", proof: "入口、服务接触点、实际交付物按一条真实动线展开，在做决定的节点停一下", finish: "给出可核实的预约或核销条件，没有资料就提示现场确认", avoid: "不编门店地址、人流、价格和核销限制", formats: []string{"store-discover", "store-visit", "signature", "group-deal"}},
	{id: "wuxia", label: "武侠", opening: "锣鼓骤停，两个角色争的偏是生活小事，形成反差", proof: "急推到手和实物，严肃报招名，反打只做一次普通真实操作", finish: "对手认真学招却递来下一样小事，定格收束", avoid: "禁止危险动作和超能力，不虚构商品能力", formats: nil},
}

var (
	shopScriptSkillsOnce sync.Once
	shopScriptSkillList  []ShopScriptSkill
	shopScriptSkillsErr  error
)

func loadBuiltinShopScriptSkills() ([]ShopScriptSkill, error) {
	shopScriptSkillsOnce.Do(func() {
		matches, err := fs.Glob(shopScriptSkillFiles, "studio_skills/*/*.md")
		if err != nil {
			shopScriptSkillsErr = err
			return
		}
		sort.Strings(matches)
		skills := make([]ShopScriptSkill, 0, len(matches))
		seen := make(map[string]bool, len(matches))
		for _, path := range matches {
			parts := strings.Split(path, "/")
			if len(parts) < 3 {
				continue
			}
			id := strings.TrimSpace(parts[1])
			if id == "" || seen[id] {
				continue
			}
			raw, err := shopScriptSkillFiles.ReadFile(path)
			if err != nil {
				shopScriptSkillsErr = fmt.Errorf("read studio skill %s: %w", path, err)
				return
			}
			name, desc, body := parseShopScriptSkillMarkdown(id, string(raw))
			seen[id] = true
			skills = append(skills, ShopScriptSkill{
				ID:           id,
				Name:         name,
				Description:  desc,
				Instructions: body,
				Enabled:      true,
			})
		}
		shopScriptSkillList = skills
	})
	if shopScriptSkillsErr != nil {
		return nil, shopScriptSkillsErr
	}
	out := make([]ShopScriptSkill, len(shopScriptSkillList))
	copy(out, shopScriptSkillList)
	return out, nil
}

func parseShopScriptSkillMarkdown(fallbackID, raw string) (name, description, body string) {
	text := strings.ReplaceAll(raw, "\r\n", "\n")
	text = strings.TrimSpace(text)
	name = fallbackID
	body = text
	if strings.HasPrefix(text, "---\n") {
		rest := text[4:]
		if idx := strings.Index(rest, "\n---\n"); idx >= 0 {
			front := rest[:idx]
			body = strings.TrimSpace(rest[idx+5:])
			for _, line := range strings.Split(front, "\n") {
				key, val, ok := strings.Cut(line, ":")
				if !ok {
					continue
				}
				key = strings.TrimSpace(key)
				val = strings.TrimSpace(val)
				val = strings.Trim(val, `"'`)
				switch key {
				case "name":
					if val != "" {
						name = val
					}
				case "description":
					description = val
				}
			}
		}
	}
	if body == "" {
		body = description
	}
	return name, description, body
}

func buildShopScriptDirectorMethod(spec shopScriptDirectorSpec) ShopScriptDirectorMethod {
	var b strings.Builder
	fmt.Fprintf(&b, "【%s · 导演执行】\n", spec.label)
	fmt.Fprintf(&b, "开场｜%s。\n", spec.opening)
	fmt.Fprintf(&b, "取证与动作｜%s。\n", spec.proof)
	fmt.Fprintf(&b, "反应与收尾｜%s。\n", spec.finish)
	fmt.Fprintf(&b, "退回重写｜%s。", spec.avoid)
	for _, fid := range spec.formats {
		if card := viraldirector.FormatInstructions(fid); card != "" {
			fmt.Fprintf(&b, "\n\n[格式规则 %s]\n%s", fid, card)
		}
	}
	formats := make([]string, len(spec.formats))
	copy(formats, spec.formats)
	return ShopScriptDirectorMethod{
		ID:           spec.id,
		Name:         spec.label,
		Label:        spec.label,
		Opening:      spec.opening,
		Proof:        spec.proof,
		Finish:       spec.finish,
		Avoid:        spec.avoid,
		Instructions: b.String(),
		Formats:      formats,
		Enabled:      true,
	}
}

func (s *Service) loadShopScriptKnowledgeOverrides() ShopScriptKnowledgeOverrides {
	var overrides ShopScriptKnowledgeOverrides
	if s == nil || s.repo == nil {
		return overrides
	}

	setting, err := s.repo.SystemSettingOptional(CommerceShopScriptKnowledgeOverridesKey)
	if err != nil {
		log.Printf("shop script knowledge overrides read failed: key=%s error=%v", CommerceShopScriptKnowledgeOverridesKey, err)
		return overrides
	}
	if setting == nil || strings.TrimSpace(setting.ValueJSON) == "" {
		// Read the old shared key only as a compatibility fallback. A malformed
		// value must never be copied or used to overwrite another configuration.
		setting, err = s.repo.SystemSettingOptional(CommerceVideoKnowledgeOverridesKey)
		if err != nil {
			log.Printf("shop script knowledge overrides compatibility read failed: key=%s error=%v", CommerceVideoKnowledgeOverridesKey, err)
			return overrides
		}
	}
	if setting == nil || strings.TrimSpace(setting.ValueJSON) == "" {
		return overrides
	}
	if err := json.Unmarshal([]byte(setting.ValueJSON), &overrides); err != nil {
		log.Printf("shop script knowledge overrides JSON malformed: key=%s error=%v", setting.Key, err)
		return ShopScriptKnowledgeOverrides{}
	}
	return overrides
}

func shopScriptItemDisabled(id, label, prefix string, disabledList []string, mapOverrides map[string]ShopScriptKnowledgeOverride) (disabled bool, customContent string) {
	idLower := strings.ToLower(strings.TrimSpace(id))
	labelTrim := strings.TrimSpace(label)
	for _, raw := range disabledList {
		candidate := strings.TrimSpace(raw)
		if candidate == "" {
			continue
		}
		trimmedPrefix := strings.TrimPrefix(strings.TrimPrefix(candidate, prefix), ":")
		if strings.EqualFold(trimmedPrefix, idLower) || (labelTrim != "" && trimmedPrefix == labelTrim) || strings.EqualFold(candidate, idLower) {
			disabled = true
			break
		}
	}
	for _, key := range []string{id, prefix + id, label} {
		if key == "" {
			continue
		}
		if ov, ok := mapOverrides[key]; ok {
			if ov.Enabled != nil {
				disabled = !*ov.Enabled
			}
			if strings.TrimSpace(ov.Content) != "" {
				customContent = strings.TrimSpace(ov.Content)
			}
		}
	}
	return disabled, customContent
}

// GetShopScriptCatalog returns the enabled commerce script skills (33 built-in
// studio skills) and 16 director methods after applying admin overrides from
// system_settings["commerce_shop_script_knowledge_overrides"].
func (s *Service) GetShopScriptCatalog() (*ShopScriptCatalog, error) {
	rawSkills, err := loadBuiltinShopScriptSkills()
	if err != nil {
		return nil, err
	}
	overrides := s.loadShopScriptKnowledgeOverrides()

	skills := make([]ShopScriptSkill, 0, len(rawSkills))
	for _, item := range rawSkills {
		disabled, custom := shopScriptItemDisabled(item.ID, item.Name, "skill:", overrides.DisabledSkills, overrides.Skills)
		if disabled {
			continue
		}
		if custom != "" {
			item.Instructions = custom
			item.Customized = true
		}
		item.Enabled = true
		skills = append(skills, item)
	}

	methods := make([]ShopScriptDirectorMethod, 0, len(builtinShopScriptDirectorMethods))
	for _, spec := range builtinShopScriptDirectorMethods {
		method := buildShopScriptDirectorMethod(spec)
		disabled, custom := shopScriptItemDisabled(method.ID, method.Label, "director:", overrides.DisabledDirectorMethods, overrides.DirectorMethods)
		if disabled {
			continue
		}
		if custom != "" {
			method.Instructions = custom
			method.Customized = true
		}
		method.Enabled = true
		methods = append(methods, method)
	}

	formatKeys := make([]string, 0, len(viraldirector.Formats))
	for id := range viraldirector.Formats {
		formatKeys = append(formatKeys, id)
	}
	sort.Strings(formatKeys)
	formats := make([]ShopScriptFormatSummary, 0, len(formatKeys))
	for _, id := range formatKeys {
		f := viraldirector.Formats[id]
		formats = append(formats, ShopScriptFormatSummary{
			ID:       id,
			Scene:    f.Scene,
			Label:    f.Label,
			Goal:     f.Goal,
			Evidence: f.Evidence,
			Angles:   viraldirector.Angles(id),
		})
	}

	return &ShopScriptCatalog{
		Skills:               skills,
		DirectorMethods:      methods,
		Formats:              formats,
		TotalSkills:          len(rawSkills),
		TotalDirectorMethods: len(builtinShopScriptDirectorMethods),
	}, nil
}

// ListShopScriptCharacters returns all script characters owned by userID.
func (s *Service) ListShopScriptCharacters(userID string) ([]model.ShopScriptCharacter, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	return s.repo.ListShopScriptCharacters(userID)
}

// CreateShopScriptCharacter creates a new user-owned host character.
func (s *Service) CreateShopScriptCharacter(userID string, input ShopScriptCharacterInput) (*model.ShopScriptCharacter, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureEcommerceVideo); err != nil {
		return nil, err
	}
	character, err := normalizeShopScriptCharacter(userID, "", input)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	character.ID = newID()
	character.CreatedAt = now
	character.UpdatedAt = now
	if err := s.repo.CreateShopScriptCharacter(character); err != nil {
		return nil, err
	}
	return character, nil
}

// UpdateShopScriptCharacter updates an existing user-owned host character.
func (s *Service) UpdateShopScriptCharacter(userID, id string, input ShopScriptCharacterInput) (*model.ShopScriptCharacter, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureEcommerceVideo); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, BadAuthRequest("缺少角色 ID")
	}
	existing, err := s.repo.ShopScriptCharacterForUser(userID, id)
	if err != nil {
		if repository.ShopScriptErrNotFound(err) {
			return nil, NotFound("主播角色不存在")
		}
		return nil, err
	}
	updated, err := normalizeShopScriptCharacter(userID, id, input)
	if err != nil {
		return nil, err
	}
	updated.CreatedAt = existing.CreatedAt
	updated.UpdatedAt = time.Now()
	if err := s.repo.UpdateShopScriptCharacter(updated); err != nil {
		if repository.ShopScriptErrNotFound(err) {
			return nil, NotFound("主播角色不存在")
		}
		return nil, err
	}
	return updated, nil
}

// DeleteShopScriptCharacter deletes a user-owned host character and detaches any
// referencing script projects while keeping their text persona snapshot intact.
func (s *Service) DeleteShopScriptCharacter(userID, id string) (int64, error) {
	if strings.TrimSpace(userID) == "" {
		return 0, Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureEcommerceVideo); err != nil {
		return 0, err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return 0, BadAuthRequest("缺少角色 ID")
	}
	detached, err := s.repo.DeleteShopScriptCharacter(userID, id)
	if err != nil {
		if repository.ShopScriptErrNotFound(err) {
			return 0, NotFound("主播角色不存在")
		}
		return 0, err
	}
	return detached, nil
}

func normalizeShopScriptCharacter(userID, id string, input ShopScriptCharacterInput) (*model.ShopScriptCharacter, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return nil, BadAuthRequest("角色名称不能为空")
	}
	if utf8.RuneCountInString(name) > shopScriptMaxNameRunes {
		return nil, BadAuthRequest("角色名称不能超过 120 字")
	}
	persona := strings.TrimSpace(input.Persona)
	if utf8.RuneCountInString(persona) > shopScriptMaxPersonaRunes {
		return nil, BadAuthRequest("角色人设过长")
	}
	tone := strings.TrimSpace(input.Tone)
	if utf8.RuneCountInString(tone) > shopScriptMaxToneRunes {
		return nil, BadAuthRequest("口吻描述不能超过 160 字")
	}
	avatarID := strings.TrimSpace(input.AvatarResourceID)
	if len(avatarID) > 36 {
		return nil, BadAuthRequest("头像资源 ID 无效")
	}
	voiceID := strings.TrimSpace(input.VoiceID)
	if len(voiceID) > 36 {
		return nil, BadAuthRequest("音色 ID 无效")
	}
	metaJSON := strings.TrimSpace(input.MetadataJSON)
	if metaJSON != "" {
		if len(metaJSON) > shopScriptMaxJSONBytes || !json.Valid([]byte(metaJSON)) {
			return nil, BadAuthRequest("角色元数据 JSON 无效")
		}
	}
	return &model.ShopScriptCharacter{
		ID:               id,
		UserID:           userID,
		Name:             name,
		Persona:          persona,
		Tone:             tone,
		AvatarResourceID: avatarID,
		VoiceID:          voiceID,
		MetadataJSON:     metaJSON,
	}, nil
}

// ListShopScriptProjects returns paginated script projects owned by userID.
func (s *Service) ListShopScriptProjects(userID string, page, pageSize int) (*ShopScriptProjectListResult, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	items, total, err := s.repo.ListShopScriptProjects(userID, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	return &ShopScriptProjectListResult{
		Items:    items,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

// GetShopScriptProject loads a single script project owned by userID.
func (s *Service) GetShopScriptProject(userID, id string) (*model.ShopScriptProject, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, BadAuthRequest("缺少剧本 ID")
	}
	project, err := s.repo.ShopScriptProjectForUser(userID, id)
	if err != nil {
		if repository.ShopScriptErrNotFound(err) {
			return nil, NotFound("剧本工程不存在")
		}
		return nil, err
	}
	return project, nil
}

// CreateShopScriptProject creates a structured script project and calculates total_duration_sec.
func (s *Service) CreateShopScriptProject(userID string, input ShopScriptProjectInput) (*model.ShopScriptProject, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureEcommerceVideo); err != nil {
		return nil, err
	}
	project, err := s.buildShopScriptProjectModel(userID, "", input)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	project.ID = newID()
	project.CreatedAt = now
	project.UpdatedAt = now
	if err := s.repo.CreateShopScriptProject(project); err != nil {
		return nil, err
	}
	return project, nil
}

// UpdateShopScriptProject updates a user-owned script project and recalculates total_duration_sec.
func (s *Service) UpdateShopScriptProject(userID, id string, input ShopScriptProjectInput) (*model.ShopScriptProject, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureEcommerceVideo); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, BadAuthRequest("缺少剧本 ID")
	}
	existing, err := s.repo.ShopScriptProjectForUser(userID, id)
	if err != nil {
		if repository.ShopScriptErrNotFound(err) {
			return nil, NotFound("剧本工程不存在")
		}
		return nil, err
	}
	updated, err := s.buildShopScriptProjectModel(userID, id, input)
	if err != nil {
		return nil, err
	}
	updated.CreatedAt = existing.CreatedAt
	updated.UpdatedAt = time.Now()
	if err := s.repo.UpdateShopScriptProject(updated); err != nil {
		if repository.ShopScriptErrNotFound(err) {
			return nil, NotFound("剧本工程不存在")
		}
		return nil, err
	}
	return updated, nil
}

// DeleteShopScriptProject removes a user-owned script project.
func (s *Service) DeleteShopScriptProject(userID, id string) error {
	if strings.TrimSpace(userID) == "" {
		return Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureEcommerceVideo); err != nil {
		return err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return BadAuthRequest("缺少剧本 ID")
	}
	if err := s.repo.DeleteShopScriptProject(userID, id); err != nil {
		if repository.ShopScriptErrNotFound(err) {
			return NotFound("剧本工程不存在")
		}
		return err
	}
	return nil
}

func (s *Service) buildShopScriptProjectModel(userID, id string, input ShopScriptProjectInput) (*model.ShopScriptProject, error) {
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return nil, BadAuthRequest("剧本标题不能为空")
	}
	if utf8.RuneCountInString(title) > shopScriptMaxTitleRunes {
		return nil, BadAuthRequest("剧本标题不能超过 200 字")
	}

	productInfoJSON := strings.TrimSpace(input.ProductInfoJSON)
	if input.ProductInfo != nil {
		encoded, err := json.Marshal(input.ProductInfo)
		if err != nil {
			return nil, err
		}
		productInfoJSON = string(encoded)
	}
	if productInfoJSON != "" && (len(productInfoJSON) > shopScriptMaxJSONBytes || !json.Valid([]byte(productInfoJSON))) {
		return nil, BadAuthRequest("商品信息 JSON 无效")
	}

	selectedSkillsJSON := strings.TrimSpace(input.SelectedSkillsJSON)
	if input.SelectedSkillIDs != nil {
		catalog, err := s.GetShopScriptCatalog()
		if err != nil {
			return nil, err
		}
		used, _ := filterShopScriptSkillIDs(input.SelectedSkillIDs, catalog.Skills)
		encoded, err := json.Marshal(used)
		if err != nil {
			return nil, err
		}
		selectedSkillsJSON = string(encoded)
	}
	if selectedSkillsJSON != "" && (len(selectedSkillsJSON) > shopScriptMaxJSONBytes || !json.Valid([]byte(selectedSkillsJSON))) {
		return nil, BadAuthRequest("已选技能 JSON 无效")
	}

	shotsJSON := strings.TrimSpace(input.ShotsJSON)
	var totalDuration int
	if input.Shots != nil {
		if len(input.Shots) > shopScriptMaxShots {
			return nil, BadAuthRequest("分镜数量超出上限")
		}
		normalized := normalizeShopScriptShots(input.Shots)
		totalDuration = calculateShopScriptDurationSec(normalized)
		encoded, err := json.Marshal(normalized)
		if err != nil {
			return nil, err
		}
		shotsJSON = string(encoded)
	} else if shotsJSON != "" {
		if len(shotsJSON) > shopScriptMaxJSONBytes || !json.Valid([]byte(shotsJSON)) {
			return nil, BadAuthRequest("分镜列表 JSON 无效")
		}
		totalDuration = calculateShopScriptDurationFromJSON(shotsJSON)
	}

	characterID := strings.TrimSpace(input.CharacterID)
	snapshotJSON := strings.TrimSpace(input.CharacterSnapshotJSON)
	if characterID != "" {
		ch, err := s.repo.ShopScriptCharacterForUser(userID, characterID)
		if err != nil {
			if repository.ShopScriptErrNotFound(err) {
				return nil, BadAuthRequest("所选主播角色不存在")
			}
			return nil, err
		}
		if snapshotJSON == "" {
			snapshotJSON = marshalCharacterSnapshot(ch)
		}
	}
	if snapshotJSON != "" && (len(snapshotJSON) > shopScriptMaxJSONBytes || !json.Valid([]byte(snapshotJSON))) {
		return nil, BadAuthRequest("角色快照 JSON 无效")
	}

	status := strings.TrimSpace(input.Status)
	if status == "" {
		status = ShopScriptStatusDraft
	}
	if len(status) > 24 {
		return nil, BadAuthRequest("剧本状态无效")
	}
	directorMethod := strings.TrimSpace(input.DirectorMethod)
	if len(directorMethod) > 80 {
		return nil, BadAuthRequest("导演方法标识过长")
	}

	return &model.ShopScriptProject{
		ID:                    id,
		UserID:                userID,
		Title:                 title,
		ProductInfoJSON:       productInfoJSON,
		DirectorMethod:        directorMethod,
		SelectedSkillsJSON:    selectedSkillsJSON,
		CharacterID:           characterID,
		CharacterSnapshotJSON: snapshotJSON,
		ShotsJSON:             shotsJSON,
		TotalDurationSec:      totalDuration,
		Status:                status,
	}, nil
}

func marshalCharacterSnapshot(ch *model.ShopScriptCharacter) string {
	if ch == nil {
		return ""
	}
	encoded, err := json.Marshal(ShopScriptCharacterSnapshot{
		ID:               ch.ID,
		Name:             ch.Name,
		Persona:          ch.Persona,
		Tone:             ch.Tone,
		AvatarResourceID: ch.AvatarResourceID,
		VoiceID:          ch.VoiceID,
	})
	if err != nil {
		return ""
	}
	return string(encoded)
}

func filterShopScriptSkillIDs(requested []string, enabledSkills []ShopScriptSkill) (used []string, ignored []string) {
	allowed := make(map[string]bool, len(enabledSkills))
	for _, sk := range enabledSkills {
		allowed[sk.ID] = true
	}
	seen := make(map[string]bool, len(requested))
	used = make([]string, 0, len(requested))
	for _, raw := range requested {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		if allowed[id] {
			used = append(used, id)
		} else {
			ignored = append(ignored, id)
		}
	}
	return used, ignored
}

func resolveShopScriptDirectorMethod(requested string, formatID string, enabledMethods []ShopScriptDirectorMethod) *ShopScriptDirectorMethod {
	query := strings.TrimSpace(requested)
	if query != "" {
		for i := range enabledMethods {
			if strings.EqualFold(enabledMethods[i].ID, query) || enabledMethods[i].Label == query {
				return &enabledMethods[i]
			}
		}
		// Allow passing a viraldirector format ID in directorMethod.
		for i := range enabledMethods {
			for _, f := range enabledMethods[i].Formats {
				if strings.EqualFold(f, query) {
					return &enabledMethods[i]
				}
			}
		}
	}
	if fmtID := strings.TrimSpace(formatID); fmtID != "" {
		for i := range enabledMethods {
			for _, f := range enabledMethods[i].Formats {
				if strings.EqualFold(f, fmtID) {
					return &enabledMethods[i]
				}
			}
		}
	}
	return nil
}

func normalizeShopScriptShots(shots []ShopScriptShot) []ShopScriptShot {
	out := make([]ShopScriptShot, len(shots))
	for i, shot := range shots {
		if shot.DurationSec < 0 {
			shot.DurationSec = 0
		}
		if shot.Index <= 0 {
			shot.Index = i + 1
		}
		shot.Title = strings.TrimSpace(shot.Title)
		shot.ShotSize = strings.TrimSpace(shot.ShotSize)
		shot.Camera = strings.TrimSpace(shot.Camera)
		shot.Scene = strings.TrimSpace(shot.Scene)
		shot.Visual = strings.TrimSpace(shot.Visual)
		shot.Action = strings.TrimSpace(shot.Action)
		shot.Dialogue = strings.TrimSpace(shot.Dialogue)
		shot.Audio = strings.TrimSpace(shot.Audio)
		shot.ProductFocus = strings.TrimSpace(shot.ProductFocus)
		shot.Transition = strings.TrimSpace(shot.Transition)
		shot.Notes = strings.TrimSpace(shot.Notes)
		out[i] = shot
	}
	return out
}

func calculateShopScriptDurationSec(shots []ShopScriptShot) int {
	var total float64
	for _, shot := range shots {
		if shot.DurationSec > 0 {
			total += shot.DurationSec
		}
	}
	return int(math.Round(total))
}

func calculateShopScriptDurationFromJSON(raw string) int {
	var shots []struct {
		DurationSec float64 `json:"durationSec"`
		DurationSn  float64 `json:"duration_sec"`
		DurationMs  float64 `json:"durationMs"`
	}
	if err := json.Unmarshal([]byte(raw), &shots); err != nil {
		return 0
	}
	var total float64
	for _, shot := range shots {
		switch {
		case shot.DurationSec > 0:
			total += shot.DurationSec
		case shot.DurationSn > 0:
			total += shot.DurationSn
		case shot.DurationMs > 0:
			total += shot.DurationMs / 1000
		}
	}
	return int(math.Round(total))
}

type shopScriptResolvedGeneration struct {
	mode             string
	scene            string
	project          *model.ShopScriptProject
	existingShots    []ShopScriptShot
	shotIndex        *int
	title            string
	productInfo      ShopScriptProductInfo
	productInfoJSON  string
	selectedSkills   []string
	ignoredSkills    []string
	skillBlocks      []ShopScriptSkill
	directorMethod   *ShopScriptDirectorMethod
	formatID         string
	characterID      string
	characterSnap    *ShopScriptCharacterSnapshot
	characterJSON    string
	characterCleared bool
	targetDuration   int
	aspectRatio      string
	language         string
	maxOutputTokens  int
	systemPrompt     string
	userPrompt       string
	channelID        string
	channelModelID   string
	logicalModelID   string
	logicalModelRev  string
	routeID          string
	modelKey         string
	provider         providerConfig
	thinkingLevel    string
}

func characterIDFromShopScriptRequest(req ShopScriptGenerateRequest) string {
	if req.ClearCharacter || req.CharacterID == nil {
		return ""
	}
	return strings.TrimSpace(*req.CharacterID)
}

func (s *Service) prepareShopScriptGeneration(userID string, req ShopScriptGenerateRequest) (*shopScriptResolvedGeneration, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureEcommerceVideo); err != nil {
		return nil, err
	}

	mode := strings.TrimSpace(strings.ToLower(req.Mode))
	if mode == "" {
		mode = ShopScriptModeGenerate
	}
	if mode != ShopScriptModeGenerate && mode != ShopScriptModePolishShot {
		return nil, BadAuthRequest("不支持的剧本生成模式：" + mode)
	}

	catalog, err := s.GetShopScriptCatalog()
	if err != nil {
		return nil, err
	}

	plan := &shopScriptResolvedGeneration{
		mode:            mode,
		scene:           shopScriptSceneGenerate,
		title:           strings.TrimSpace(req.Title),
		productInfo:     req.ProductInfo,
		productInfoJSON: strings.TrimSpace(req.ProductInfoJSON),
		formatID:        strings.TrimSpace(req.Format),
		targetDuration:  req.TargetDurationSec,
		aspectRatio:     strings.TrimSpace(req.AspectRatio),
		language:        strings.TrimSpace(req.Language),
		maxOutputTokens: req.MaxOutputTokens,
	}
	if mode == ShopScriptModePolishShot {
		plan.scene = shopScriptScenePolish
	}

	// Load existing project when projectId is supplied.
	if projectID := strings.TrimSpace(req.ProjectID); projectID != "" {
		existing, err := s.repo.ShopScriptProjectForUser(userID, projectID)
		if err != nil {
			if repository.ShopScriptErrNotFound(err) {
				return nil, NotFound("剧本工程不存在")
			}
			return nil, err
		}
		plan.project = existing
		if plan.title == "" {
			plan.title = existing.Title
		}
		if plan.productInfoJSON == "" && existing.ProductInfoJSON != "" {
			plan.productInfoJSON = existing.ProductInfoJSON
		}
		if req.SelectedSkillIDs == nil && existing.SelectedSkillsJSON != "" {
			var selectedSkillIDs []string
			if json.Unmarshal([]byte(existing.SelectedSkillsJSON), &selectedSkillIDs) == nil {
				req.SelectedSkillIDs = &selectedSkillIDs
			}
		}
		if strings.TrimSpace(req.DirectorMethod) == "" {
			req.DirectorMethod = existing.DirectorMethod
		}
		if req.ClearCharacter || (req.CharacterID != nil && strings.TrimSpace(*req.CharacterID) == "") {
			plan.characterCleared = true
			emptyCharacterID := ""
			req.CharacterID = &emptyCharacterID
		} else if req.CharacterID == nil && existing.CharacterID != "" {
			characterID := existing.CharacterID
			req.CharacterID = &characterID
		}
		if !plan.characterCleared && existing.CharacterSnapshotJSON != "" {
			var snap ShopScriptCharacterSnapshot
			if json.Unmarshal([]byte(existing.CharacterSnapshotJSON), &snap) == nil {
				plan.characterSnap = &snap
				plan.characterJSON = existing.CharacterSnapshotJSON
			}
		}
		if existing.ShotsJSON != "" {
			_ = json.Unmarshal([]byte(existing.ShotsJSON), &plan.existingShots)
		}
	}

	// Override existing shots if caller supplied explicit shots slice.
	if len(req.Shots) > 0 {
		plan.existingShots = normalizeShopScriptShots(req.Shots)
	}

	// Validate polish_shot target index.
	if mode == ShopScriptModePolishShot {
		if req.ShotIndex == nil {
			return nil, BadAuthRequest("单镜润色需要提供 shotIndex")
		}
		idx := *req.ShotIndex
		if idx < 0 || idx >= len(plan.existingShots) {
			return nil, BadAuthRequest("shotIndex 超出当前分镜范围")
		}
		plan.shotIndex = &idx
	}

	// Resolve productInfo <-> JSON.
	if plan.productInfoJSON != "" {
		if !json.Valid([]byte(plan.productInfoJSON)) {
			return nil, BadAuthRequest("商品信息 JSON 无效")
		}
		if plan.productInfo.Name == "" && plan.productInfo.RawText == "" && len(plan.productInfo.SellingPoints) == 0 {
			_ = json.Unmarshal([]byte(plan.productInfoJSON), &plan.productInfo)
		}
	} else if encoded, err := json.Marshal(plan.productInfo); err == nil {
		plan.productInfoJSON = string(encoded)
	}

	// Validate / filter skill IDs safely (unknown or disabled IDs are ignored, never panic).
	requestedSkillIDs := []string(nil)
	if req.SelectedSkillIDs != nil {
		requestedSkillIDs = *req.SelectedSkillIDs
	}
	usedSkills, ignoredSkills := filterShopScriptSkillIDs(requestedSkillIDs, catalog.Skills)
	plan.selectedSkills = usedSkills
	plan.ignoredSkills = ignoredSkills
	skillByID := make(map[string]ShopScriptSkill, len(catalog.Skills))
	for _, sk := range catalog.Skills {
		skillByID[sk.ID] = sk
	}
	for _, id := range usedSkills {
		if sk, ok := skillByID[id]; ok {
			plan.skillBlocks = append(plan.skillBlocks, sk)
		}
	}

	// Resolve director method safely (disabled or unknown ignored cleanly).
	plan.directorMethod = resolveShopScriptDirectorMethod(req.DirectorMethod, plan.formatID, catalog.DirectorMethods)

	// Resolve character snapshot if characterId is provided. An explicit empty
	// characterId or clearCharacter keeps the project detached from its old role.
	if req.ClearCharacter {
		plan.characterCleared = true
	}
	if req.CharacterID != nil && strings.TrimSpace(*req.CharacterID) == "" {
		plan.characterCleared = true
	}
	if charID := characterIDFromShopScriptRequest(req); charID != "" {
		ch, err := s.repo.ShopScriptCharacterForUser(userID, charID)
		if err != nil {
			if repository.ShopScriptErrNotFound(err) {
				return nil, BadAuthRequest("所选主播角色不存在")
			}
			return nil, err
		}
		plan.characterID = ch.ID
		plan.characterSnap = &ShopScriptCharacterSnapshot{
			ID:               ch.ID,
			Name:             ch.Name,
			Persona:          ch.Persona,
			Tone:             ch.Tone,
			AvatarResourceID: ch.AvatarResourceID,
			VoiceID:          ch.VoiceID,
		}
		plan.characterJSON = marshalCharacterSnapshot(ch)
	}

	// Normalize production settings via commerceproduction.
	if plan.targetDuration <= 0 {
		plan.targetDuration = shopScriptDefaultDurationSec
	}
	if plan.targetDuration > shopScriptMaxDurationSec {
		plan.targetDuration = shopScriptMaxDurationSec
	}
	if !commerceproduction.ValidAspectRatio(plan.aspectRatio) {
		plan.aspectRatio = "9:16"
	}
	if plan.language == "" {
		plan.language = "zh-CN"
	}
	if plan.maxOutputTokens <= 0 {
		if mode == ShopScriptModePolishShot {
			plan.maxOutputTokens = shopScriptPolishMaxTokens
		} else {
			plan.maxOutputTokens = shopScriptDefaultMaxTokens
		}
	}
	if plan.maxOutputTokens > shopScriptMaxAllowedTokens {
		plan.maxOutputTokens = shopScriptMaxAllowedTokens
	}
	if plan.title == "" {
		if plan.productInfo.Name != "" {
			plan.title = plan.productInfo.Name + " 带货剧本"
		} else {
			plan.title = "电商带货剧本"
		}
	}

	// Build system & user prompts.
	plan.systemPrompt, plan.userPrompt = buildShopScriptPrompts(plan, req.Instruction)

	// Resolve text model selection.
	if err := s.resolveShopScriptModel(userID, req, plan); err != nil {
		return nil, err
	}
	return plan, nil
}

func (s *Service) resolveShopScriptModel(userID string, req ShopScriptGenerateRequest, plan *shopScriptResolvedGeneration) error {
	access, err := s.userGroupAccess(userID)
	if err != nil {
		return err
	}

	logicalModelID := strings.TrimSpace(req.LogicalModelID)
	channelModelID := strings.TrimSpace(req.ChannelModelID)
	var channelID, modelKey string

	if logicalModelID == "" && channelModelID == "" {
		// The video Agent may provide a dedicated script model. Use it only when
		// the current user can actually route text through that logical model.
		if configuredID := s.shopScriptVideoAgentLogicalModelID(); configuredID != "" {
			if _, routeErr := s.ResolveLogicalModel(access, configuredID, ModelRequestIntent{Capability: "text"}); routeErr == nil {
				logicalModelID = configuredID
			} else {
				log.Printf("shop script video Agent script model unavailable: logical_model_id=%s error=%v", configuredID, routeErr)
			}
		}
		if logicalModelID == "" {
			// Fall back to the administrator's configured ecommerce planning text model.
			if setting, err := s.EcommerceAgentSetting(); err == nil {
				ref := setting.planningRef()
				logicalModelID = ref.LogicalModelID
				channelModelID = ref.ChannelModelID
				channelID = ref.ChannelID
				modelKey = ref.ModelKey
				plan.thinkingLevel = setting.ThinkingLevel
			}
		}
	}

	if logicalModelID != "" {
		routed, err := s.ResolveLogicalModel(access, logicalModelID, ModelRequestIntent{Capability: "text"})
		if err != nil {
			return err
		}
		plan.logicalModelID = routed.LogicalModel.ID
		plan.logicalModelRev = routed.Revision.ID
		plan.routeID = routed.Route.ID
		plan.channelModelID = routed.ChannelModel.ID
		channelID = routed.ChannelModel.ChannelID
		modelKey = routed.ChannelModel.ModelKey
	} else if channelModelID != "" {
		cm, err := s.repo.ChannelModel(channelModelID)
		if err != nil || !cm.Enabled || cm.DeletedAt.Valid {
			return InvalidModelSelection("指定的文本模型不存在或已停用")
		}
		if cm.Capability != "text" {
			return InvalidModelSelection("所选模型不支持文本生成")
		}
		plan.channelModelID = cm.ID
		channelID = cm.ChannelID
		modelKey = cm.ModelKey
	}

	if channelID == "" || modelKey == "" {
		return BadAuthRequest("请先选择用于剧本生成的文本模型")
	}
	if err := access.requireChannel(channelID); err != nil {
		return err
	}
	resolved, err := s.resolveProviderConfig(providerConfig{ChannelID: channelID, Model: modelKey}, nil)
	if err != nil {
		return err
	}
	plan.channelID = channelID
	plan.modelKey = modelKey
	plan.provider = resolved
	return nil
}

func (s *Service) shopScriptVideoAgentLogicalModelID() string {
	if s == nil || s.repo == nil {
		return ""
	}
	setting, err := s.repo.SystemSettingOptional(commerceVideoAgentSettingsKey)
	if err != nil || setting == nil || strings.TrimSpace(setting.ValueJSON) == "" {
		return ""
	}
	var cfg struct {
		ScriptLogicalModelID string `json:"scriptLogicalModelId"`
	}
	if err := json.Unmarshal([]byte(setting.ValueJSON), &cfg); err != nil {
		log.Printf("shop script video Agent settings JSON malformed: key=%s error=%v", commerceVideoAgentSettingsKey, err)
		return ""
	}
	return strings.TrimSpace(cfg.ScriptLogicalModelID)
}

func buildShopScriptPrompts(plan *shopScriptResolvedGeneration, instruction string) (systemPrompt, userPrompt string) {
	settings := commerceproduction.Settings{
		AspectRatio:    plan.aspectRatio,
		EpisodeSeconds: plan.targetDuration,
		Language:       plan.language,
	}.Normalized()

	var sys strings.Builder
	if plan.mode == ShopScriptModePolishShot {
		sys.WriteString("你是资深电商短视频编剧与分镜润色导演。只润色用户指定的单个镜头，保持与前后镜头动作、视线、声音与商品事实的连续性。")
		sys.WriteString("\n只返回严格 JSON 对象，不要包含 Markdown 代码块或多余说明，格式为：{\"shot\":{\"index\":1,\"title\":\"\",\"durationSec\":3,\"shotSize\":\"\",\"camera\":\"\",\"scene\":\"\",\"visual\":\"\",\"action\":\"\",\"dialogue\":\"\",\"audio\":\"\",\"productFocus\":\"\",\"transition\":\"\",\"notes\":\"\"}}。")
		sys.WriteString("\n禁止虚构价格、销量、检测报告、功效承诺或未提供的商品规格。")
	} else {
		fmt.Fprintf(&sys, "你是资深电商短视频编剧与分镜导演。目标画幅 %s，目标总时长约 %d 秒，语言 %s。", settings.AspectRatio, settings.EpisodeSeconds, settings.Language)
		sys.WriteString("\n必须基于已确认的商品事实输出结构化可拍摄分镜，禁止虚构价格、销量、库存、检测数据或绝对功效。")
		sys.WriteString("\n只返回严格 JSON 对象，不要包含 Markdown 代码块或多余说明，格式为：{\"title\":\"\",\"shots\":[{\"index\":1,\"title\":\"\",\"durationSec\":3,\"shotSize\":\"\",\"camera\":\"\",\"scene\":\"\",\"visual\":\"\",\"action\":\"\",\"dialogue\":\"\",\"audio\":\"\",\"productFocus\":\"\",\"transition\":\"\",\"notes\":\"\"}]}。")
	}

	if styleNote := commerceproduction.RenderStylePrompt(plan.productInfo.Notes); styleNote != "" {
		sys.WriteString("\n\n【制作约束】\n" + styleNote)
	}
	if plan.directorMethod != nil {
		sys.WriteString("\n\n" + plan.directorMethod.Instructions)
	}
	if plan.formatID != "" {
		sys.WriteString("\n\n【结构执行契约】\n" + viraldirector.StructureRule(plan.formatID))
		if plan.formatID == viraldirector.DramaCommerceFormat {
			sys.WriteString("\n" + viraldirector.DramaCommerceExecution())
		}
	}
	if proof := viraldirector.ProductProof(plan.productInfo.Name, plan.productInfo.Category, plan.productInfo.Scene); proof.Instructions != "" && plan.mode == ShopScriptModeGenerate {
		sys.WriteString("\n\n【商品证据边界】\n" + proof.Instructions)
	}
	for _, sk := range plan.skillBlocks {
		fmt.Fprintf(&sys, "\n\n【技能 %s】\n%s", sk.ID, sk.Instructions)
	}
	if plan.characterSnap != nil && (plan.characterSnap.Name != "" || plan.characterSnap.Persona != "" || plan.characterSnap.Tone != "") {
		sys.WriteString("\n\n【主播角色人设与口吻】")
		if plan.characterSnap.Name != "" {
			fmt.Fprintf(&sys, "\n名称：%s", plan.characterSnap.Name)
		}
		if plan.characterSnap.Tone != "" {
			fmt.Fprintf(&sys, "\n口吻：%s", plan.characterSnap.Tone)
		}
		if plan.characterSnap.Persona != "" {
			fmt.Fprintf(&sys, "\n人设：%s", plan.characterSnap.Persona)
		}
	}

	var usr strings.Builder
	if plan.mode == ShopScriptModePolishShot && plan.shotIndex != nil {
		idx := *plan.shotIndex
		// Pass ONLY the target shot and its immediate previous/next neighbors
		// to minimize token consumption while keeping continuity.
		ctxPayload := map[string]any{
			"targetIndex": idx,
			"targetShot":  plan.existingShots[idx],
		}
		if idx > 0 {
			ctxPayload["previousShot"] = plan.existingShots[idx-1]
		}
		if idx+1 < len(plan.existingShots) {
			ctxPayload["nextShot"] = plan.existingShots[idx+1]
		}
		encoded, _ := json.Marshal(ctxPayload)
		usr.WriteString("请仅润色以下 targetShot（参考相邻 previousShot / nextShot 保持衔接），保持 index 与总节奏协调：\n")
		usr.Write(encoded)
		if inst := strings.TrimSpace(instruction); inst != "" {
			usr.WriteString("\n润色要求：" + inst)
		}
		return sys.String(), usr.String()
	}

	fmt.Fprintf(&usr, "剧本标题：%s\n", plan.title)
	if plan.productInfo.Name != "" {
		fmt.Fprintf(&usr, "商品名称：%s\n", plan.productInfo.Name)
	}
	if plan.productInfo.Category != "" {
		fmt.Fprintf(&usr, "品类：%s\n", plan.productInfo.Category)
	}
	if len(plan.productInfo.SellingPoints) > 0 {
		fmt.Fprintf(&usr, "已确认卖点：%s\n", strings.Join(plan.productInfo.SellingPoints, "；"))
	}
	if plan.productInfo.TargetAudience != "" {
		fmt.Fprintf(&usr, "目标人群：%s\n", plan.productInfo.TargetAudience)
	}
	if plan.productInfo.PriceOrPromo != "" {
		fmt.Fprintf(&usr, "已确认价格/优惠：%s\n", plan.productInfo.PriceOrPromo)
	}
	if plan.productInfo.RawText != "" {
		fmt.Fprintf(&usr, "补充资料：%s\n", plan.productInfo.RawText)
	}
	fmt.Fprintf(&usr, "目标时长：%d 秒；画幅：%s\n", settings.EpisodeSeconds, settings.AspectRatio)
	if inst := strings.TrimSpace(instruction); inst != "" {
		usr.WriteString("创作要求：" + inst + "\n")
	}
	return sys.String(), usr.String()
}

// GenerateShopScript runs synchronous script generation or single-shot polish with
// commerce_billing_bridge pre-check, BillingOrder reservation, actual usage settlement,
// difference refund, and failure full refund.
func (s *Service) GenerateShopScript(ctx context.Context, userID string, req ShopScriptGenerateRequest) (*ShopScriptGenerateResult, error) {
	return s.executeShopScriptGeneration(ctx, userID, req, false, nil, nil)
}

// StreamShopScript runs script generation or single-shot polish with upstream SSE
// streaming. Validation, model resolution, quote check, and credit reservation all
// complete BEFORE onStart is called so pre-flight errors return real HTTP JSON errors.
func (s *Service) StreamShopScript(
	ctx context.Context,
	userID string,
	req ShopScriptGenerateRequest,
	onStart func(meta map[string]any),
	onDelta func(chunk string),
) (*ShopScriptGenerateResult, error) {
	return s.executeShopScriptGeneration(ctx, userID, req, true, onStart, onDelta)
}

func shopScriptBillingFailureUncertain(err error) bool {
	var upstream providerHTTPError
	if errors.As(err, &upstream) {
		switch upstream.StatusCode {
		case 524, http.StatusGatewayTimeout:
			return true
		default:
			// An explicit HTTP response is a known upstream failure. Its body may
			// contain words such as "timeout" without making the billing state
			// uncertain.
			return false
		}
	}
	return billingFailureUncertain(err) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF)
}

func (s *Service) executeShopScriptGeneration(
	ctx context.Context,
	userID string,
	req ShopScriptGenerateRequest,
	stream bool,
	onStart func(meta map[string]any),
	onDelta func(chunk string),
) (*ShopScriptGenerateResult, error) {
	plan, err := s.prepareShopScriptGeneration(userID, req)
	if err != nil {
		return nil, err
	}

	creditsEnabled, err := s.FeatureEnabled(FeatureCredits)
	if err != nil {
		return nil, err
	}

	fullPrompt := plan.systemPrompt + "\n\n" + plan.userPrompt
	var billingOrder *model.BillingOrder
	if creditsEnabled {
		quote, qErr := s.QuoteCommerceAction(CommerceQuoteRequest{
			UserID:         userID,
			Capability:     "text",
			LogicalModelID: plan.logicalModelID,
			ChannelModelID: plan.channelModelID,
			Scene:          plan.scene,
			Units:          1,
			Params: map[string]any{
				"prompt":     fullPrompt,
				"max_tokens": plan.maxOutputTokens,
			},
		})
		if qErr != nil {
			return nil, qErr
		}
		if !quote.Sufficient {
			return nil, insufficientCreditsAppError(quote)
		}

		idemKey := strings.TrimSpace(req.IdempotencyKey)
		if idemKey == "" {
			idemKey = "shop-script:" + newID()
		} else {
			idemKey = "shop-script:" + idemKey
		}
		est := tokenBillingEstimate{
			InputTokens:  estimatedTokens([]byte(fullPrompt)),
			OutputTokens: int64(plan.maxOutputTokens),
		}
		order, bErr := s.newBillingOrderWithPriceTier(userID, "", idemKey, plan.channelID, plan.modelKey, "text", plan.scene, 1, est, "")
		if bErr != nil {
			return nil, bErr
		}
		// Enforce the pre-charged max token cap so actual settlement never exceeds reservation.
		order.ChargeLimitSet = true
		order.ChargeLimitMicrocredits = order.AmountMicrocredits
		if plan.channelModelID != "" {
			order.ChannelModelID = plan.channelModelID
		}
		if err := s.repo.ReserveBillingOrder(order); err != nil {
			var poolErr *repository.InsufficientPoolCreditsError
			if errors.As(err, &poolErr) {
				return nil, insufficientCreditsAppError(CommerceQuoteResult{TotalMicrocredits: order.AmountMicrocredits, AvailableCredits: quote.AvailableCredits})
			}
			if errors.Is(err, repository.ErrInsufficientCredits) {
				return nil, insufficientCreditsAppError(CommerceQuoteResult{TotalMicrocredits: order.AmountMicrocredits, AvailableCredits: quote.AvailableCredits})
			}
			return nil, err
		}
		if err := s.repo.MarkBillingRunning(order.ID); err != nil {
			_ = s.repo.RefundBillingOrder(order.ID, "任务启动失败，已退回预留积分")
			return nil, err
		}
		billingOrder = order
	}

	if onStart != nil {
		meta := map[string]any{
			"mode":           plan.mode,
			"usedSkills":     plan.selectedSkills,
			"ignoredSkills":  plan.ignoredSkills,
			"directorMethod": "",
		}
		if plan.directorMethod != nil {
			meta["directorMethod"] = plan.directorMethod.ID
		}
		if plan.shotIndex != nil {
			meta["shotIndex"] = *plan.shotIndex
		}
		if billingOrder != nil {
			meta["billingOrderId"] = billingOrder.ID
			meta["reservedMicrocredits"] = billingOrder.AmountMicrocredits
		}
		onStart(meta)
	}

	// Build provider call context so recordProviderRequest automatically logs usage into ApiCallLog.
	callCtx, cancel := context.WithTimeout(ctx, shopScriptGenerateTimeout)
	defer cancel()
	proxyURL := ""
	if ch, err := s.SystemChannel(plan.channelID); err == nil && ch != nil {
		proxyURL = ch.ProxyURL
	}
	analytics := providerAnalyticsContext{
		Service:     s,
		Billing:     s.taskBilling(),
		UserID:      userID,
		ChannelID:   plan.channelID,
		ProxyURL:    proxyURL,
		Capability:  "text",
		Operation:   plan.scene,
		Model:       plan.modelKey,
		RequestKind: "create",
	}
	if billingOrder != nil {
		analytics.BillingOrderID = billingOrder.ID
		analytics.BillingMode = billingOrder.BillingMode
	}
	callCtx = context.WithValue(callCtx, providerAnalyticsKey{}, analytics)
	callCtx = withProtocolRegistry(callCtx, plan.provider.registry)

	providerCfg := plan.provider
	providerCfg.SystemPrompt = plan.systemPrompt
	input := canvasGenerationInput{
		Mode:            "text",
		Prompt:          plan.userPrompt,
		Config:          providerCfg,
		StreamText:      stream,
		MaxOutputTokens: plan.maxOutputTokens,
		TextOptions: canvasTextOptions{
			ThinkingLevel:   plan.thinkingLevel,
			MaxOutputTokens: plan.maxOutputTokens,
		},
		OnTextDelta: onDelta,
	}

	rawResult, runErr := runTextTask(callCtx, input)
	if runErr != nil {
		if billingOrder != nil {
			if shopScriptBillingFailureUncertain(runErr) {
				_ = s.repo.MarkBillingUncertain(billingOrder.ID, runErr.Error())
			} else {
				_ = s.repo.RefundBillingOrder(billingOrder.ID, runErr.Error())
			}
		}
		return nil, runErr
	}
	content, _ := rawResult["text"].(string)

	var (
		finalShots   []ShopScriptShot
		polishedShot *ShopScriptShot
		finalTitle   = plan.title
	)
	if plan.mode == ShopScriptModePolishShot && plan.shotIndex != nil {
		polished, parseErr := parseShopScriptPolishedShot(content)
		if parseErr != nil {
			if billingOrder != nil {
				_ = s.repo.RefundBillingOrder(billingOrder.ID, "单镜润色返回结构无效："+parseErr.Error())
			}
			return nil, BadAuthRequest("单镜润色返回格式无效：" + parseErr.Error())
		}
		idx := *plan.shotIndex
		if polished.Index <= 0 {
			polished.Index = plan.existingShots[idx].Index
		}
		finalShots = make([]ShopScriptShot, len(plan.existingShots))
		copy(finalShots, plan.existingShots)
		finalShots[idx] = polished
		finalShots = normalizeShopScriptShots(finalShots)
		polishedCopy := finalShots[idx]
		polishedShot = &polishedCopy
	} else {
		parsedTitle, shots, parseErr := parseShopScriptOutput(content)
		if parseErr != nil {
			if billingOrder != nil {
				_ = s.repo.RefundBillingOrder(billingOrder.ID, "剧本返回结构无效："+parseErr.Error())
			}
			return nil, BadAuthRequest("剧本生成返回格式无效：" + parseErr.Error())
		}
		if parsedTitle != "" {
			finalTitle = parsedTitle
		}
		finalShots = normalizeShopScriptShots(shots)
	}

	// Persist the generated project before settling billing. A successful upstream
	// call with a failed project write must refund the reservation completely.
	refundPersistenceFailure := func(cause error) error {
		if billingOrder == nil {
			return cause
		}
		if refundErr := s.repo.RefundBillingOrder(billingOrder.ID, "剧本结果保存失败："+cause.Error()); refundErr != nil {
			return errors.Join(cause, fmt.Errorf("剧本结果保存失败后的退款失败：%w", refundErr))
		}
		return cause
	}
	totalDuration := calculateShopScriptDurationSec(finalShots)
	shotsBytes, err := json.Marshal(finalShots)
	if err != nil {
		return nil, refundPersistenceFailure(err)
	}
	skillsBytes, err := json.Marshal(plan.selectedSkills)
	if err != nil {
		return nil, refundPersistenceFailure(err)
	}
	directorID := ""
	if plan.directorMethod != nil {
		directorID = plan.directorMethod.ID
	}

	characterID := plan.characterID
	characterSnapshotJSON := plan.characterJSON
	if plan.project != nil && !plan.characterCleared {
		characterID = firstNonEmpty(characterID, plan.project.CharacterID)
		characterSnapshotJSON = firstNonEmpty(characterSnapshotJSON, plan.project.CharacterSnapshotJSON)
	}
	now := time.Now()
	var project *model.ShopScriptProject
	if plan.project != nil {
		project = &model.ShopScriptProject{
			ID:                    plan.project.ID,
			UserID:                userID,
			Title:                 finalTitle,
			ProductInfoJSON:       plan.productInfoJSON,
			DirectorMethod:        firstNonEmpty(directorID, plan.project.DirectorMethod),
			SelectedSkillsJSON:    string(skillsBytes),
			CharacterID:           characterID,
			CharacterSnapshotJSON: characterSnapshotJSON,
			ShotsJSON:             string(shotsBytes),
			TotalDurationSec:      totalDuration,
			Status:                ShopScriptStatusGenerated,
			CreatedAt:             plan.project.CreatedAt,
			UpdatedAt:             now,
		}
		if err := s.repo.UpdateShopScriptProject(project); err != nil {
			return nil, refundPersistenceFailure(err)
		}
	} else {
		project = &model.ShopScriptProject{
			ID:                    newID(),
			UserID:                userID,
			Title:                 finalTitle,
			ProductInfoJSON:       plan.productInfoJSON,
			DirectorMethod:        directorID,
			SelectedSkillsJSON:    string(skillsBytes),
			CharacterID:           characterID,
			CharacterSnapshotJSON: characterSnapshotJSON,
			ShotsJSON:             string(shotsBytes),
			TotalDurationSec:      totalDuration,
			Status:                ShopScriptStatusGenerated,
			CreatedAt:             now,
			UpdatedAt:             now,
		}
		if err := s.repo.CreateShopScriptProject(project); err != nil {
			return nil, refundPersistenceFailure(err)
		}
	}

	// Settle billing order from recorded ApiCallLog usage only after the project
	// is durable. A settlement failure leaves the saved result for reconciliation.
	var usage ShopScriptTokenUsage
	if billingOrder != nil {
		if err := s.repo.SettleBillingOrder(billingOrder.ID, ""); err != nil {
			if errors.Is(err, repository.ErrBillingUsageUnavailable) {
				_ = s.repo.MarkBillingUncertain(billingOrder.ID, "剧本生成完成但缺少上游 Token 用量，待人工核对")
			} else {
				_ = s.repo.MarkBillingUncertain(billingOrder.ID, "剧本结算失败："+err.Error())
			}
			return nil, err
		}
		if settled, err := s.repo.BillingOrder(billingOrder.ID); err == nil && settled != nil {
			usage = ShopScriptTokenUsage{
				InputTokens:        settled.InputTokens,
				OutputTokens:       settled.OutputTokens,
				CachedTokens:       settled.CachedTokens,
				CacheWriteTokens:   settled.CacheWriteTokens,
				ChargedMicrocredit: settled.ActualAmountMicrocredits,
				RefundMicrocredit:  settled.RefundedAmountMicrocredits,
				ReservedMicrocred:  settled.ReservedAmountMicrocredits,
			}
		}
	}

	result := &ShopScriptGenerateResult{
		Project:          project,
		Shots:            finalShots,
		PolishedShot:     polishedShot,
		ShotIndex:        plan.shotIndex,
		UsedSkills:       plan.selectedSkills,
		IgnoredSkills:    plan.ignoredSkills,
		DirectorMethod:   directorID,
		TotalDurationSec: totalDuration,
		Usage:            usage,
	}
	if billingOrder != nil {
		result.BillingOrderID = billingOrder.ID
	}
	return result, nil
}

func extractShopScriptJSONObject(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.HasPrefix(trimmed, "```") {
		if nl := strings.IndexByte(trimmed, '\n'); nl >= 0 {
			trimmed = trimmed[nl+1:]
		}
		if end := strings.LastIndex(trimmed, "```"); end >= 0 {
			trimmed = trimmed[:end]
		}
		trimmed = strings.TrimSpace(trimmed)
	}
	start := strings.IndexByte(trimmed, '{')
	end := strings.LastIndexByte(trimmed, '}')
	if start >= 0 && end > start {
		return trimmed[start : end+1]
	}
	return trimmed
}

func parseShopScriptOutput(raw string) (string, []ShopScriptShot, error) {
	cleaned := extractShopScriptJSONObject(raw)
	var envelope struct {
		Title string           `json:"title"`
		Shots []ShopScriptShot `json:"shots"`
	}
	if err := json.Unmarshal([]byte(cleaned), &envelope); err != nil {
		return "", nil, err
	}
	if len(envelope.Shots) == 0 {
		return "", nil, errors.New("未解析到任何分镜")
	}
	return strings.TrimSpace(envelope.Title), envelope.Shots, nil
}

func parseShopScriptPolishedShot(raw string) (ShopScriptShot, error) {
	cleaned := extractShopScriptJSONObject(raw)
	var envelope struct {
		Shot *ShopScriptShot `json:"shot"`
	}
	if err := json.Unmarshal([]byte(cleaned), &envelope); err == nil && envelope.Shot != nil {
		return *envelope.Shot, nil
	}
	var shot ShopScriptShot
	if err := json.Unmarshal([]byte(cleaned), &shot); err != nil {
		return ShopScriptShot{}, err
	}
	if shot.Title == "" && shot.Visual == "" && shot.Action == "" && shot.Dialogue == "" && shot.DurationSec == 0 {
		return ShopScriptShot{}, errors.New("润色结果为空")
	}
	return shot, nil
}
