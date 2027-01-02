package com.nckik.music.core

import kotlin.math.roundToLong

// 保留调用方提供的曲目字段和原始 ID 类型。
typealias LibraryTrack = Map<String, Any?>

object LibraryIndex {
    val INDEX_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#".map { it.toString() }
    val VIEW_MODES = listOf("songs", "albums", "artists", "folders", "hires")

    // 与 library-index.js 同序，按 A 到 Z 分组。一级字采用 GB2312 区位顺序，补充繁体和姓氏读音。
    private fun lookup(vararg groups: String) = buildMap {
        groups.forEachIndexed { i, chars -> chars.forEach { put(it, 'A' + i) } }
    }
    private val latin = lookup(
        "AaÀÁÂÃÄÅàáâãäåĀāĂăĄąǍǎǞǟǠǡǺǻȀȁȂȃȦȧḀḁẠạẢảẤấẦầẨẩẪẫẬậẮắẰằẲẳẴẵẶặæÆ",
        "BbḂḃḄḅḆḇ",
        "CcÇçĆćĈĉĊċČčḈḉ",
        "DdĎďḊḋḌḍḎḏḐḑḒḓđĐðÐ",
        "EeÈÉÊËèéêëĒēĔĕĖėĘęĚěȄȅȆȇȨȩḔḕḖḗḘḙḚḛḜḝẸẹẺẻẼẽẾếỀềỂểỄễỆệ",
        "FfḞḟ",
        "GgĜĝĞğĠġĢģǦǧǴǵḠḡ",
        "HhĤĥȞȟḢḣḤḥḦḧḨḩḪḫẖħĦ",
        "IiÌÍÎÏìíîïĨĩĪīĬĭĮįİıǏǐȈȉȊȋḬḭḮḯỈỉỊị",
        "JjĴĵǰ",
        "KkĶķǨǩḰḱḲḳḴḵ",
        "LlĹĺĻļĽľḶḷḸḹḺḻḼḽłŁ",
        "MmḾḿṀṁṂṃ",
        "NnÑñŃńŅņŇňǸǹṄṅṆṇṈṉṊṋ",
        "OoÒÓÔÕÖòóôõöŌōŎŏŐőƠơǑǒǪǫǬǭȌȍȎȏȪȫȬȭȮȯȰȱṌṍṎṏṐṑṒṓỌọỎỏỐốỒồỔổỖỗỘộỚớỜờỞởỠỡỢợøØœŒ",
        "PpṔṕṖṗ",
        "Qq",
        "RrŔŕŖŗŘřȐȑȒȓṘṙṚṛṜṝṞṟ",
        "SsŚśŜŝŞşŠšſȘșṠṡṢṣṤṥṦṧṨṩẛßẞ",
        "TtŢţŤťȚțṪṫṬṭṮṯṰṱẗþÞ",
        "UuÙÚÛÜùúûüŨũŪūŬŭŮůŰűŲųƯưǓǔǕǖǗǘǙǚǛǜȔȕȖȗṲṳṴṵṶṷṸṹṺṻỤụỦủỨứỪừỬửỮữỰự",
        "VvṼṽṾṿ",
        "WwŴŵẀẁẂẃẄẅẆẇẈẉẘ",
        "XxẊẋẌẍ",
        "YyÝýÿŶŷŸȲȳẎẏẙỲỳỴỵỶỷỸỹ",
        "ZzŹźŻżŽžẐẑẒẓẔẕ"
    )
    private val han = lookup(
        "啊阿埃挨哎唉哀皑癌蔼矮艾碍爱隘鞍氨安俺按暗岸胺案肮昂盎凹敖熬翱袄傲奥懊澳暧皚藹礙愛骯襖奧曖",
        "芭捌扒叭吧笆八疤巴拔跋靶把耙坝霸罢爸白柏百摆佰败拜稗斑班搬扳般颁板版扮拌伴瓣半办绊邦帮梆榜膀绑棒磅蚌镑傍谤苞胞包褒剥薄雹保堡饱宝抱报暴豹鲍爆杯碑悲卑北辈背贝钡倍狈备惫焙被奔苯本笨崩绷甭泵蹦迸逼鼻比鄙笔彼碧蓖蔽毕毙毖币庇痹闭敝弊必辟壁臂避陛鞭边编贬扁便变卞辨辩辫遍标彪膘表鳖憋别瘪彬斌濒滨宾摈兵冰柄丙秉饼炳病并玻菠播拨钵波博勃搏铂箔伯帛舶脖膊渤泊驳捕卜哺补埠不布步簿部怖贲邴壩罷擺敗頒辦絆幫綁鎊謗剝飽寶報鮑輩貝鋇狽備憊繃筆畢斃幣閉邊編貶變辯辮標鱉別癟瀕濱賓擯餅撥缽鉑駁補賁",
        "擦猜裁材才财睬踩采彩菜蔡餐参蚕残惭惨灿苍舱仓沧藏操糙槽曹草厕策侧册测层蹭插叉茬茶碴搽察岔差诧拆柴豺搀掺蝉馋谗缠铲产阐颤昌猖场尝常长偿肠厂敞畅唱倡超抄钞朝嘲潮巢吵炒车扯撤掣彻澈郴臣辰尘晨忱沉陈趁衬撑称城橙成呈乘程惩澄诚承逞骋秤吃痴持匙池迟弛驰耻齿侈尺赤翅斥炽充冲虫崇宠抽酬畴踌稠愁筹绸瞅丑臭初出橱厨躇锄雏滁除楚础储矗搐触处揣川穿椽传船喘串疮窗幢床闯创吹炊捶锤垂春椿醇唇淳纯蠢戳绰疵茨磁雌辞慈瓷词此刺赐次聪葱囱匆从丛凑粗醋簇促蹿篡窜摧崔催脆瘁粹淬翠村存寸磋撮搓措挫错褚晁丞璀璨財參蠶殘慚慘燦蒼艙倉滄廁側冊測層詫攙摻蟬饞讒纏鏟產闡顫場嘗長償腸廠暢鈔車徹塵襯撐稱懲誠騁癡遲馳恥齒熾沖蟲寵疇躊籌綢櫥廚鋤雛礎儲觸處傳瘡闖創錘純綽辭詞賜聰蔥囪從叢湊躥竄錯陳宸",
        "搭达答瘩打大呆歹傣戴带殆代贷袋待逮怠耽担丹郸掸胆旦氮但惮淡诞弹蛋当挡党荡档刀捣蹈倒岛祷导到稻悼道盗德得的蹬灯登等瞪凳邓堤低滴迪敌笛狄涤嫡抵底地蒂第帝弟递缔颠掂滇碘点典靛垫电佃甸店惦奠淀殿碉叼雕凋刁掉吊钓调跌爹碟蝶迭谍叠丁盯叮钉顶鼎锭定订丢东冬董懂动栋侗恫冻洞兜抖斗陡豆逗痘都督毒犊独读堵睹赌杜镀肚度渡妒端短锻段断缎堆兑队对墩吨蹲敦顿囤钝盾遁掇哆多夺垛躲朵跺舵剁惰堕隊鄧達帶貸擔鄲撣膽憚誕彈當擋黨蕩檔搗島禱導盜燈敵滌遞締顛點墊電釣調諜疊釘頂錠訂丟東動棟凍犢獨讀賭鍍鍛斷緞兌對噸頓鈍奪墮",
        "蛾峨鹅俄额讹娥恶厄扼遏鄂饿恩而儿耳尔饵洱二贰鵝額訛惡餓兒爾餌貳",
        "发罚筏伐乏阀法珐藩帆番翻樊矾钒繁凡烦反返范贩犯饭泛坊芳方肪房防妨仿访纺放菲非啡飞肥匪诽吠肺废沸费芬酚吩氛分纷坟焚汾粉奋份忿愤粪丰封枫蜂峰锋风疯烽逢冯缝讽奉凤佛否夫敷肤孵扶拂辐幅氟符伏俘服浮涪福袱弗甫抚辅俯釜斧脯腑府腐赴副覆赋复傅付阜父腹负富讣附妇缚咐髮發罰閥琺礬釩煩販飯訪紡飛誹廢費紛墳奮憤糞豐楓鋒風瘋馮縫諷鳳膚輻撫輔賦復負訃婦縛霏斐馥",
        "噶嘎该改概钙盖溉干甘杆柑竿肝赶感秆敢赣冈刚钢缸肛纲岗港杠篙皋高膏羔糕搞镐稿告哥歌搁戈鸽胳疙割革葛格蛤阁隔铬个各给根跟耕更庚羹埂耿梗工攻功恭龚供躬公宫弓巩汞拱贡共钩勾沟苟狗垢构购够辜菇咕箍估沽孤姑鼓古蛊骨谷股故顾固雇刮瓜剐寡挂褂乖拐怪棺关官冠观管馆罐惯灌贯光广逛瑰规圭硅归龟闺轨鬼诡癸桂柜跪贵刽辊滚棍锅郭国果裹过郜鋼該鈣蓋桿趕稈贛岡剛綱崗鎬擱鴿閣鉻個給龔宮鞏貢鉤溝茍構購夠蠱顧剮掛關觀館慣貫廣規歸龜閨軌詭貴劊輥滾鍋國過",
        "哈骸孩海氦亥害骇酣憨邯韩含涵寒函喊罕翰撼捍旱憾悍焊汗汉夯杭航壕嚎豪毫郝好耗号浩呵喝荷菏核禾和何合盒貉阂河涸赫褐鹤贺嘿黑痕很狠恨哼亨横衡恒轰哄烘虹鸿洪宏弘红喉侯猴吼厚候后呼乎忽瑚壶葫胡蝴狐糊湖弧虎唬护互沪户花哗华猾滑画划化话槐徊怀淮坏欢环桓还缓换患唤痪豢焕涣宦幻荒慌黄磺蝗簧皇凰惶煌晃幌恍谎灰挥辉徽恢蛔回毁悔慧卉惠晦贿秽会烩汇讳诲绘荤昏婚魂浑混豁活伙火获或惑霍货祸扈逅後駭韓漢號閡鶴賀橫轟鴻紅壺護滬戶嘩華畫劃話懷壞歡環還緩換喚瘓煥渙黃謊揮輝毀賄穢會燴匯諱誨繪葷渾獲貨禍晗皓樺桦",
        "",
        "击圾基机畸稽积箕肌饥迹激讥鸡姬绩缉吉极棘辑籍集及急疾汲即嫉级挤几脊己蓟技冀季伎祭剂悸济寄寂计记既忌际妓继纪嘉枷夹佳家加荚颊贾甲钾假稼价架驾嫁歼监坚尖笺间煎兼肩艰奸缄茧检柬碱硷拣捡简俭剪减荐槛鉴践贱见键箭件健舰剑饯渐溅涧建僵姜将浆江疆蒋桨奖讲匠酱降蕉椒礁焦胶交郊浇骄娇嚼搅铰矫侥脚狡角饺缴绞剿教酵轿较叫窖揭接皆秸街阶截劫节桔杰捷睫竭洁结姐戒藉芥界借介疥诫届巾筋斤金今津襟紧锦仅谨进靳晋禁近烬浸尽劲荆兢茎睛晶鲸京惊精粳经井警景颈静境敬镜径痉靖竟竞净炯窘揪究纠玖韭久灸九酒厩救旧臼舅咎就疚鞠拘狙疽居驹菊局咀矩举沮聚拒据巨具距踞锯俱句惧炬剧捐鹃娟倦眷卷绢撅攫抉掘倔爵觉决诀绝均菌钧军君峻俊竣浚郡骏嵇郏暨湫鸠擊機積饑跡譏雞績緝極輯級擠幾薊劑濟計記際繼紀夾莢頰賈鉀價駕殲監堅箋間艱緘繭檢堿鹼揀撿簡儉減薦檻鑒踐賤見鍵艦劍餞漸濺澗將漿蔣槳獎講醬膠澆驕嬌攪鉸矯僥腳餃繳絞轎較階節潔結誡屆緊錦僅謹進晉燼盡勁荊莖鯨驚經頸靜鏡徑痙競凈糾廄舊駒舉據鋸懼劇鵑絹覺決訣絕鈞軍駿郟鳩傑絳婧瑾菁",
        "喀咖卡咯开揩楷凯慨刊堪勘坎砍看康慷糠扛抗亢炕考拷烤靠坷苛柯棵磕颗科壳咳可渴克刻客课肯啃垦恳坑吭空恐孔控抠口扣寇枯哭窟苦酷库裤夸垮挎跨胯块筷侩快宽款匡筐狂框矿眶旷况亏盔岿窥葵奎魁傀馈愧溃坤昆捆困括扩廓阔夔蒯珂開凱顆殼課墾懇摳庫褲塊儈寬礦曠況虧巋窺饋潰擴闊阚闞",
        "垃拉喇蜡腊辣啦莱来赖蓝婪栏拦篮阑兰澜谰揽览懒缆烂滥琅榔狼廊郎朗浪捞劳牢老佬姥酪烙涝勒乐雷镭蕾磊累儡垒擂肋类泪棱楞冷厘梨犁黎篱狸离漓理李里鲤礼莉荔吏栗丽厉励砾历利傈例俐痢立粒沥隶力璃哩俩联莲连镰廉怜涟帘敛脸链恋炼练粮凉梁粱良两辆量晾亮谅撩聊僚疗燎寥辽潦了撂镣廖料列裂烈劣猎琳林磷霖临邻鳞淋凛赁吝拎玲菱零龄铃伶羚凌灵陵岭领另令溜琉榴硫馏留刘瘤流柳六龙聋咙笼窿隆垄拢陇楼娄搂篓漏陋芦卢颅庐炉掳卤虏鲁麓碌露路赂鹿潞禄录陆戮驴吕铝侣旅履屡缕虑氯律率滤绿峦挛孪滦卵乱掠略抡轮仑沦纶论萝螺罗逻锣箩骡裸落洛骆络栾蔺郦逯璐裡珑珞泷蠟臘萊來賴藍欄攔籃闌蘭瀾讕攬覽懶纜爛濫瑯撈勞澇鐳壘類淚籬貍離鯉禮麗厲勵礫歷瀝隸倆聯蓮連鐮憐漣簾斂臉鏈戀煉練糧涼兩輛諒療遼鐐獵臨鄰鱗凜賃齡鈴靈嶺領餾劉龍聾嚨籠壟攏隴樓婁摟簍蘆盧顱廬爐擄鹵虜魯賂祿錄陸驢呂鋁侶屢縷慮濾綠巒攣孿灤亂掄輪侖淪綸論蘿羅邏鑼籮騾駱絡欒藺酈瓏瀧樂伦倫嵐岚",
        "妈麻玛码蚂马骂嘛吗埋买麦卖迈脉瞒馒蛮满蔓曼慢漫谩芒茫盲氓忙莽猫茅锚毛矛铆卯茂冒帽貌贸么玫枚梅酶霉煤没眉媒镁每美昧寐妹媚门闷们萌蒙檬盟锰猛梦孟眯醚靡糜迷谜弥米秘觅泌蜜密幂棉眠绵冕免勉娩缅面苗描瞄藐秒渺庙妙蔑灭民抿皿敏悯闽明螟鸣铭名命谬摸摹蘑模膜磨摩魔抹末莫墨默沫漠寞陌谋牟某拇牡亩姆母墓暮幕募慕木目睦牧穆闵缪宓茉眸媽瑪碼螞馬罵嗎買麥賣邁脈瞞饅蠻滿謾貓錨鉚貿沒鎂門悶們錳夢瞇謎彌覓冪綿緬廟滅憫閩鳴銘謬謀畝閔繆茗",
        "拿哪呐钠那娜纳氖乃奶耐奈南男难囊挠脑恼闹淖呢馁内嫩能妮霓倪泥尼拟你匿腻逆溺蔫拈年碾撵捻念娘酿鸟尿捏聂孽啮镊镍涅您柠狞凝宁拧泞牛扭钮纽脓浓农弄奴努怒女暖虐疟挪懦糯诺乜吶鈉納難撓腦惱鬧餒內擬膩攆釀鳥聶嚙鑷鎳檸獰寧擰濘鈕紐膿濃農瘧諾",
        "哦欧鸥殴藕呕偶沤歐鷗毆嘔漚",
        "啪趴爬帕怕琶拍排牌徘湃派攀潘盘磐盼畔判叛乓庞旁耪胖抛咆刨炮袍跑泡呸胚培裴赔陪配佩沛喷盆砰抨烹澎彭蓬棚硼篷膨朋鹏捧碰坯砒霹批披劈琵毗啤脾疲皮匹痞僻屁譬篇偏片骗飘漂瓢票撇瞥拼频贫品聘乒坪苹萍平凭瓶评屏坡泼颇婆破魄迫粕剖扑铺仆莆葡菩蒲埔朴圃普浦谱曝瀑逄濮盤龐拋賠噴鵬騙飄頻貧蘋憑評潑頗撲鋪樸譜",
        "仇期欺栖戚妻七凄漆柒沏其棋奇歧畦崎脐齐旗祈祁骑起岂乞企启契砌器气迄弃汽泣讫掐恰洽牵扦钎铅千迁签仟谦乾黔钱钳前潜遣浅谴堑嵌欠歉枪呛腔羌墙蔷强抢橇锹敲悄桥瞧乔侨巧鞘撬翘峭俏窍切茄且怯窃钦侵亲秦琴勤芹擒禽寝沁青轻氢倾卿清擎晴氰情顷请庆琼穷秋丘邱球求囚酋泅趋区蛆曲躯屈驱渠取娶龋趣去圈颧权醛泉全痊拳犬券劝缺炔瘸却鹊榷确雀裙群覃裘卻璩阙倩薔琦棲臍齊騎豈啟氣棄訖牽釬鉛遷簽謙錢鉗潛淺譴塹槍嗆墻強搶鍬橋喬僑翹竅竊欽親寢輕氫傾頃請慶瓊窮趨區軀驅齲顴權勸鵲確闕瞿琪绮綺祺芊",
        "然燃冉染瓤壤攘嚷让饶扰绕惹热壬仁人忍韧任认刃妊纫扔仍日戎茸蓉荣融熔溶容绒冗揉柔肉茹蠕儒孺如辱乳汝入褥软阮蕊瑞锐闰润若弱芮讓饒擾繞熱韌認紉榮絨軟銳閏潤睿",
        "单撒洒萨腮鳃塞赛三叁伞散桑嗓丧搔骚扫嫂瑟色涩森僧莎砂杀刹沙纱傻啥煞筛晒珊苫杉山删煽衫闪陕擅赡膳善汕扇缮墒伤商赏晌上尚裳梢捎稍烧芍勺韶少哨邵绍奢赊蛇舌舍赦摄射慑涉社设砷申呻伸身深娠绅神沈审婶甚肾慎渗声生甥牲升绳省盛剩胜圣师失狮施湿诗尸虱十石拾时什食蚀实识史矢使屎驶始式示士世柿事拭誓逝势是嗜噬适仕侍释饰氏市恃室视试收手首守寿授售受瘦兽蔬枢梳殊抒输叔舒淑疏书赎孰熟薯暑曙署蜀黍鼠属术述树束戍竖墅庶数漱恕刷耍摔衰甩帅栓拴霜双爽谁水睡税吮瞬顺舜说硕朔烁斯撕嘶思私司丝死肆寺嗣四伺似饲巳松耸怂颂送宋讼诵搜艘擞嗽苏酥俗素速粟僳塑溯宿诉肃酸蒜算虽隋随绥髓碎岁穗遂隧祟孙损笋蓑梭唆缩琐索锁所莘殳厍邃嵩灑薩鰓賽傘喪騷掃澀殺剎紗篩曬刪閃陜贍繕墑傷賞燒紹賒攝懾設紳審嬸腎滲聲繩勝師獅濕詩時蝕實識駛勢適釋飾視試壽獸樞輸書贖屬術樹豎數帥雙誰稅順說碩爍絲飼聳慫頌訟誦擻蘇訴肅雖隨綏歲孫損筍縮瑣鎖厙單姗",
        "塌他它她塔獭挞蹋踏胎苔抬台泰酞太态汰坍摊贪瘫滩坛檀痰潭谭谈坦毯袒碳探叹炭汤塘搪堂棠膛唐糖倘躺淌趟烫掏涛滔绦萄桃逃淘陶讨套特藤腾疼誊梯剔踢锑提题蹄啼体替嚏惕涕剃屉天添填田甜恬舔腆挑条迢眺跳贴铁帖厅听烃汀廷停亭庭挺艇通桐酮瞳同铜彤童桶捅筒统痛偷投头透凸秃突图徒途涂屠土吐兔湍团推颓腿蜕褪退吞屯臀拖托脱鸵陀驮驼椭妥拓唾钭邰霆臺獺撻態攤貪癱灘壇譚談嘆湯燙濤討騰謄銻題體屜條貼鐵廳聽烴銅統頭禿圖團頹蛻脫鴕馱駝橢鈄婷",
        "",
        "",
        "挖哇蛙洼娃瓦袜歪外豌弯湾玩顽丸烷完碗挽晚皖惋宛婉万腕汪王亡枉网往旺望忘妄威巍微危韦违桅围唯惟为潍维苇萎委伟伪尾纬未蔚味畏胃喂魏位渭谓尉慰卫瘟温蚊文闻纹吻稳紊问嗡翁瓮挝蜗涡窝我斡卧握沃巫呜钨乌污诬屋无芜梧吾吴毋武五捂午舞伍侮坞戊雾晤物勿务悟误隗薇玮灣汶襪彎頑萬網韋違圍為濰維葦偉偽緯謂衛溫聞紋穩問甕撾蝸渦窩臥嗚鎢烏誣無蕪吳塢霧務誤瑋雯炜",
        "解昔熙析西硒矽晰嘻吸锡牺稀息希悉膝夕惜熄烯溪汐犀檄袭席习媳喜铣洗系隙戏细瞎虾匣霞辖暇峡侠狭下厦夏吓掀锨先仙鲜纤咸贤衔舷闲涎弦嫌显险现献县腺馅羡宪陷限线相厢镶香箱襄湘乡翔祥详想响享项巷橡像向象萧硝霄削哮嚣销消宵淆晓小孝校肖啸笑效楔些歇蝎鞋协挟携邪斜胁谐写械卸蟹懈泄泻谢屑薪芯锌欣辛新忻心信衅星腥猩惺兴刑型形邢行醒幸杏性姓兄凶胸匈汹雄熊休修羞朽嗅锈秀袖绣墟戌需虚嘘须徐许蓄酗叙旭序畜恤絮婿绪续轩喧宣悬旋玄选癣眩绚靴薛学穴雪血勋熏循旬询寻驯巡殉汛训讯逊迅荀郗胥璇萱筱邂玺錫犧襲習銑戲細蝦轄峽俠狹廈嚇鮮纖賢銜閑顯險現獻縣餡羨憲線廂鑲鄉詳響項囂銷曉嘯協挾攜脅諧寫瀉謝鋅釁興兇洶銹繡虛噓須許敘緒續軒懸選癬絢學勛詢尋馴訓訊遜璽蕭鑫馨曦炫",
        "压押鸦鸭呀丫芽牙蚜崖衙涯雅哑亚讶焉咽阉烟淹盐严研蜒岩延言颜阎炎沿奄掩眼衍演艳堰燕厌砚雁唁彦焰宴谚验殃央鸯秧杨扬佯疡羊洋阳氧仰痒养样漾邀腰妖瑶摇尧遥窑谣姚咬舀药要耀椰噎耶爷野冶也页掖业叶曳腋夜液一壹医揖铱依伊衣颐夷遗移仪胰疑沂宜姨彝椅蚁倚已乙矣以艺抑易邑屹亿役臆逸肄疫亦裔意毅忆义益溢诣议谊译异翼翌绎茵荫因殷阴姻吟银淫寅饮尹引隐印英樱婴鹰应缨莹萤营荧蝇迎赢盈影颖硬映哟拥佣臃痈庸雍踊蛹咏泳涌永恿勇用幽优悠忧尤由邮铀犹油游酉有友右佑釉诱又幼迂淤于盂榆虞愚舆余俞逾鱼愉渝渔隅予娱雨与屿禹宇语羽玉域芋郁吁遇喻峪御愈欲狱育誉浴寓裕预豫驭鸳渊冤元垣袁原援辕园员圆猿源缘远苑愿怨院曰约越跃钥岳粤月悦阅耘云郧匀陨允运蕴酝晕韵孕闫於羿鬱晏庾奕筠瑜宥漪烊壓鴉鴨啞亞訝閹煙鹽嚴巖顏閻艷厭硯彥諺驗鴦楊揚瘍陽癢養樣瑤搖堯遙窯謠藥爺頁業葉醫銥頤遺儀蟻藝億憶義詣議誼譯異繹蔭陰銀飲隱櫻嬰鷹應纓瑩螢營熒蠅贏穎喲擁傭癰踴詠優憂郵鈾猶誘輿魚漁娛與嶼語獄譽預馭鴛淵轅園員圓緣遠約躍鑰粵悅閱鄖勻隕運蘊醞暈韻閆音烨燁雲鈺钰旖嫣",
        "匝砸杂栽哉灾宰载再在咱攒暂赞赃脏葬遭糟凿藻枣早澡蚤躁噪造皂灶燥责择则泽贼怎增憎赠扎喳渣札轧铡闸眨栅榨咋乍炸诈摘斋宅窄债寨瞻毡詹粘沾盏斩辗崭展蘸栈占战站湛绽樟章彰漳张掌涨杖丈帐账仗胀瘴障招昭找沼赵照罩兆肇召遮折哲蛰辙者锗蔗这浙珍斟真甄砧臻贞针侦枕疹诊震振镇阵蒸挣睁征狰争怔整拯正政帧症郑证芝枝支吱蜘知肢脂汁之织职直植殖执值侄址指止趾只旨纸志挚掷至致置帜峙制智秩稚质炙痔滞治窒中盅忠钟衷终种肿重仲众舟周州洲诌粥轴肘帚咒皱宙昼骤珠株蛛朱猪诸诛逐竹烛煮拄瞩嘱主著柱助蛀贮铸筑住注祝驻抓爪拽专砖转撰赚篆桩庄装妆撞壮状椎锥追赘坠缀谆准捉拙卓桌琢茁酌啄着灼浊兹咨资姿滋淄孜紫仔籽滓子自渍字鬃棕踪宗综总纵邹走奏揍租足卒族祖诅阻组钻纂嘴醉最罪尊遵昨左佐柞做作坐座昝訾竺鍾筝雜災載攢暫贊贓臟鑿棗責擇則澤賊贈軋鍘閘柵詐齋債氈盞斬輾嶄棧戰綻張漲帳賬脹趙蟄轍鍺這貞針偵診鎮陣掙睜猙爭幀癥鄭證織職執紙摯擲幟質滯鐘終種腫眾謅軸皺晝驟豬諸誅燭矚囑貯鑄駐專磚轉賺樁莊裝妝壯狀錐贅墜綴諄準濁茲資漬蹤綜總縱鄒詛組鉆箏曾查翟喆臧璋栀梓芷"
    )

    private fun Char.space() = this in '\t'..'\r' || this == ' ' || this == '\u00a0' || this == '\ufeff' ||
        this == '\u1680' || this in '\u2000'..'\u200a' || this == '\u2028' || this == '\u2029' ||
        this == '\u202f' || this == '\u205f' || this == '\u3000'
    private fun String.clean() = trim { it.space() }
    private fun fold(text: String) = buildString {
        for (c in text.clean()) append(latin[c]?.lowercaseChar() ?: c)
    }
    fun pinyinInitial(text: String): String {
        val c = text.firstOrNull { !it.space() } ?: return "#"
        return (latin[c] ?: han[c] ?: '#').toString()
    }
    fun pinyinInitials(text: String) = buildString {
        for (c in text) (latin[c] ?: han[c])?.let { append(it.lowercaseChar()) }
    }

    private fun LibraryTrack.text(key: String) = get(key)?.toString().orEmpty().clean()
    private fun LibraryTrack.num(key: String) = text(key).toDoubleOrNull()?.takeIf { it.isFinite() } ?: 0.0
    private fun bits(t: LibraryTrack) = t.num("bitsPerSample").takeUnless { it == 0.0 } ?: t.num("bitDepth")
    private val lossless = setOf("flac", "wav", "alac", "ape", "aiff", "dsd", "dsf", "dff", "pcm")
    private val dsd = Regex("""dsd\d*|dsf|dff""")
    private fun formats(t: LibraryTrack) = listOf("codec", "format", "ext")
        .map { fold(t.text(it)).removePrefix(".") }.filter { it.isNotEmpty() }

    fun isHiResTrack(track: LibraryTrack): Boolean {
        (track["isHiRes"] as? Boolean)?.let { return it }
        val tags = formats(track)
        if (tags.any { dsd.matches(it) }) return true
        return (tags.isEmpty() || tags.any { it in lossless }) &&
            (track.num("sampleRate") > 48000 || bits(track) >= 24)
    }
    fun isLosslessTrack(track: LibraryTrack) = isHiResTrack(track) || formats(track).any { it in lossless || dsd.matches(it) }

    // 数字段按有效长度和字典序比较，避免大整数溢出。
    private val parts = Regex("""\d+|\D+""")
    internal fun natural(a: String, b: String): Int {
        val left = parts.findAll(fold(a)).iterator()
        val right = parts.findAll(fold(b)).iterator()
        while (left.hasNext() && right.hasNext()) {
            var x = left.next().value
            var y = right.next().value
            if (x[0] in '0'..'9' && y[0] in '0'..'9') {
                x = x.trimStart('0')
                y = y.trimStart('0')
                if (x.length != y.length) return x.length.compareTo(y.length)
            }
            if (x != y) return x.compareTo(y)
        }
        return left.hasNext().compareTo(right.hasNext())
    }
    private val byTitle = Comparator<LibraryTrack> { a, b -> natural(a.text("title"), b.text("title")) }
    private fun letterIndex(name: String) = INDEX_LETTERS.indexOf(pinyinInitial(name))

    data class Section(val letter: String, val startIndex: Int, val count: Int)
    data class Songs(val tracks: List<LibraryTrack>, val sections: List<Section>)
    fun groupBySongs(tracks: List<LibraryTrack>): Songs {
        val sorted = tracks.sortedWith(compareBy<LibraryTrack> { letterIndex(it.text("title")) }.then(byTitle))
        val sections = mutableListOf<Section>()
        var start = 0
        for ((letter, count) in sorted.groupingBy { pinyinInitial(it.text("title")) }.eachCount()) {
            sections.add(Section(letter, start, count))
            start += count
        }
        return Songs(sorted, sections)
    }

    private fun artist(t: LibraryTrack) = t.text("artist").ifEmpty { "未知艺人" }
    private fun albumKey(t: LibraryTrack) = t.text("album").ifEmpty { "未知专辑" } to
        t.text("albumArtist").ifEmpty { artist(t) }
    private fun present(value: Any?) = when (value) {
        null, false, "" -> false
        is Number -> value.toDouble() != 0.0
        else -> true
    }
    private fun cover(items: List<LibraryTrack>) = (items.firstOrNull {
        present(it["hasCover"]) || present(it["cover"]) || present(it["coverUrl"])
    } ?: items.first())["id"]

    data class Album(
        val album: String, val albumArtist: String, val tracks: List<LibraryTrack>,
        val totalDuration: Double, val year: Any?, val coverTrackId: Any?,
    ) {
        val letter = pinyinInitial(album)
        val trackCount = tracks.size
        val isHiRes = tracks.any(::isHiResTrack)
    }
    fun groupByAlbums(tracks: List<LibraryTrack>): List<Album> {
        val order = compareBy<LibraryTrack>({ it.num("discNumber").coerceAtLeast(1.0) },
            { it.text("trackNumber").substringBefore('/').toIntOrNull()?.takeIf { n -> n > 0 } ?: Int.MAX_VALUE }).then(byTitle)
        // 电脑副本沿用发送端的专辑标识，合辑不按单曲歌手拆分，也不与同名专辑混排。
        return tracks.groupBy { it.text("offlineAlbum").ifBlank { null } ?: albumKey(it) }.values.flatMap { group ->
            val years = group.map { it.text("year") }.filter(String::isNotBlank).distinct()
            if (group.first().text("offlineAlbum").isBlank() && years.size > 1) group.groupBy { it.text("year") }.values
            else listOf(group)
        }.map { group ->
            val items = group.sortedWith(order)
            val first = items.first()
            val key = albumKey(first)
            val name = if (first.text("offlineAlbum").isNotBlank() && first.text("albumArtist").isBlank() &&
                items.any { artist(it) != artist(first) }) "群星" else key.second
            Album(key.first, name, items, items.sumOf { it.num("duration") },
                items.firstOrNull { present(it["year"]) }?.get("year"), cover(items))
        }.sortedWith(compareBy<Album> { letterIndex(it.album) }
            .thenComparator { a, b -> natural(a.album, b.album) }
            .thenComparator { a, b -> natural(a.albumArtist, b.albumArtist) })
    }

    data class Artist(val artist: String, val tracks: List<LibraryTrack>, val coverTrackId: Any?) {
        val letter = pinyinInitial(artist)
        val trackCount = tracks.size
        val isHiRes = tracks.any(::isHiResTrack)
        val albumCount = tracks.map(::albumKey).toSet().size
    }
    fun groupByArtists(tracks: List<LibraryTrack>) = tracks.groupBy(::artist).map { (name, items) ->
        Artist(name, items, cover(items))
    }.sortedWith(compareBy<Artist> { letterIndex(it.artist) }.thenComparator { a, b -> natural(a.artist, b.artist) })

    private val drive = Regex("^[A-Za-z]:")
    private fun directory(path: String): String {
        val raw = path.clean().replace('\\', '/')
        val prefix = when {
            raw.startsWith("//") -> "//"
            raw.startsWith('/') -> "/"
            else -> ""
        }
        val body = raw.split('/').filter { it.isNotEmpty() }.joinToString("/")
        val normalized = drive.replace(body) { it.value.uppercase() }
        return prefix + normalized + if (drive.matches(body)) "/" else ""
    }
    private fun parent(path: String): String {
        if (path == "/" || (path.endsWith('/') && drive.matches(path.dropLast(1))) ||
            (path.startsWith("//") && '/' !in path.drop(2))) return ""
        return when (val i = path.lastIndexOf('/')) {
            -1 -> ""
            0 -> "/"
            else -> directory(path.substring(0, i))
        }
    }
    fun normalizeFolderPath(filePath: String): String {
        val raw = filePath.clean().substringBefore('#').replace('\\', '/')
        val path = directory(raw)
        return if (raw.endsWith('/') || drive.matches(raw)) path else parent(path)
    }
    private fun file(t: LibraryTrack) = t.text("filePath").ifEmpty { t.text("path") }
    private fun folder(t: LibraryTrack) = directory(t.text("folderPath")).ifEmpty { normalizeFolderPath(file(t)) }

    data class Folder(val path: String, val parentPath: String?, val depth: Int) {
        val name = path.substringAfterLast('/').ifEmpty { path }
        val directTracks = mutableListOf<LibraryTrack>()
        val childPaths = mutableListOf<String>()
        var totalTrackCount = 0
        var isHiResCount = 0
    }
    data class FolderTree(val rootPaths: List<String>, val folders: List<Folder>)
    fun buildFolderTree(tracks: List<LibraryTrack>): FolderTree {
        val nodes = mutableMapOf<String, Folder>()
        val roots = mutableListOf<String>()
        for (t in tracks) {
            val path = folder(t)
            val chain = generateSequence(path) { parent(it).ifEmpty { null } }.toList().asReversed()
            val hires = isHiResTrack(t)
            chain.forEachIndexed { depth, p ->
                val node = nodes.getOrPut(p) {
                    val parentPath = chain.getOrNull(depth - 1)
                    (if (parentPath == null) roots else nodes.getValue(parentPath).childPaths).add(p)
                    Folder(p, parentPath, depth)
                }
                node.totalTrackCount++
                if (hires) node.isHiResCount++
                if (p == path) node.directTracks.add(t)
            }
        }
        nodes.values.forEach { it.childPaths.sortWith(::natural) }
        return FolderTree(roots.sortedWith(::natural), nodes.values.sortedWith { a, b -> natural(a.path, b.path) })
    }

    fun filterHiRes(tracks: List<LibraryTrack>) = tracks.filter(::isHiResTrack).sortedWith(
        compareByDescending<LibraryTrack> { it.num("sampleRate") }.thenByDescending(::bits).then(byTitle)
    )

    private val words = Regex("[a-z]+")
    fun searchLocalTracks(tracks: List<LibraryTrack>, query: String): List<LibraryTrack> {
        val terms = fold(query).replace('\\', '/').map { if (it.space()) ' ' else it }
            .joinToString("").split(' ').filter { it.isNotEmpty() }
        if (terms.isEmpty()) return tracks.toList()
        return tracks.mapNotNull { t ->
            val tags = listOf("title", "artist", "album").map { fold(t.text(it)) }
            val title = tags.first()
            val aliases by lazy(LazyThreadSafetyMode.NONE) {
                tags.flatMap { s ->
                    listOf(pinyinInitials(s), words.findAll(s).joinToString("") { it.value.take(1) })
                }
            }
            val paths by lazy(LazyThreadSafetyMode.NONE) {
                listOf(fold(t.text("fileName")), fold(file(t)).replace('\\', '/'), fold(t.text("folderPath")).replace('\\', '/'))
            }
            var score = 0
            for (term in terms) {
                score += when {
                    title == term -> 5
                    title.startsWith(term) -> 4
                    term in title -> 3
                    tags.any { term in it } || aliases.any { term in it } -> 2
                    paths.any { term in it } -> 1
                    else -> return@mapNotNull null
                }
            }
            t to score
        }.sortedByDescending { it.second }.map { it.first }
    }

    private val timestamp = Regex("""\[(?:(\d+):(\d{1,2})(?:[.:](\d{1,3}))?|(\d+),\d+)\]""")
    private val wordTime = Regex("""\(\d+,\d+,-?\d+\)|<\d+:\d{1,2}(?:[.:]\d{1,3})?>""")
    private fun parse(source: String): Map<Long, List<String>> {
        val lines = mutableMapOf<Long, MutableList<String>>()
        for (raw in source.lineSequence()) {
            val times = mutableListOf<Long>()
            val body = timestamp.replace(raw) {
                val (_, m, s, fraction, ms) = it.groupValues
                times.add(ms.toLongOrNull() ?: ((m.toLong() * 60 + s.toLong()) * 1000 + fraction.padEnd(3, '0').toLong()))
                ""
            }.replace(wordTime, "").clean()
            if (body.isNotEmpty()) for (time in times) lines.getOrPut(time) { mutableListOf() }.add(body)
        }
        return lines
    }

    // 按原始毫秒匹配译文，再平移并输出百分秒。
    fun buildExportLrc(lrc: String, tr: String = "", offsetSec: Double = 0.0, includeTranslation: Boolean = true): String {
        val translation = if (includeTranslation) parse(tr) else emptyMap()
        fun pad(n: Long) = n.toString().padStart(2, '0')
        return parse(lrc).toSortedMap().flatMap { (time, lines) ->
            val ticks = ((time + offsetSec * 1000) / 10).roundToLong().coerceAtLeast(0)
            val stamp = "[" + pad(ticks / 6000) + ":" + pad(ticks / 100 % 60) + "." + pad(ticks % 100) + "]"
            (lines + translation[time].orEmpty()).map { stamp + it }
        }.joinToString("\n")
    }
}
