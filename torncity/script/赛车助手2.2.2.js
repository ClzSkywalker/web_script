// ==UserScript==
// @name         赛车助手2.2.2[修复版]
// @namespace    帅哥黑猫警长
// @version      2.2.2
// @description  改装助手+赛车助手
// @author       SherrifCat[2893458]
// @match        https://www.torn.com/page.php?sid=racing*
// @grant        none
// ==/UserScript==

//2.2.0 2025-10-22 新增2辆车改装  增加配置推荐  增加攻略
//2.2.1 2025-11-16 修复Volt GT 改&荐 SR-> LR
//2.2.1 2025-12-25 修复按钮消失的问题
//2.2.2 2026-12-02 修复改装染色：底色刷到 .bg-wrap、加「需买/已有」角标与统计、购买后自动重染

(function() {
    'use strict';

    // 结果页重定向逻辑 - 添加在代码最前面
    function checkAndRedirectResultPage() {
        const currentUrl = window.location.href;

        // 检查是否是结果页面（包含特定参数）
        if (currentUrl.includes('tab=cars') &&
            currentUrl.includes('section=changeRacingCar') &&
            currentUrl.includes('step=changeRacingCar')) {

            // 重定向到tab=log来规避UI问题
            const newUrl = currentUrl.replace('tab=cars', 'tab=log');
            if (newUrl !== currentUrl) {
                console.log('检测到结果页面，自动重定向到日志视图...');
                window.location.href = newUrl;
                return true; // 表示已重定向
            }
        }
        return false; // 表示未重定向
    }

    // 在脚本开始时检查并执行重定向
    if (checkAndRedirectResultPage()) {
        return; // 如果已重定向，则停止执行后续代码
    }

    //改车列表 option添加名称 car_type 则为对应的型号
    var options = ['Edomondo Nsx [T,SR,T3]',
                   'Edomondo Nsx [D,SR,T3]',
                   'Lambrini Torobravo [T,LR,T3]',
                   'Veloria LFA [T,LR,T3]',
                   'Edomondo Nsx [T,SR,T2]',
                   'Volt GT [T,LR,T3]',
                   'Mercia SLR [T,LR,T3]',
                   'Colina Tanprice [D,SR,T3]',
                   'Echo R8 [D,SR,T3]'
                  ];

    var car_type = [['T','SR','T3'],
                    ['D','SR','T3'],
                    ['T','LR','T3'],
                    ['T','LR','T3'],
                    ['T','SR','T2'],
                    ['T','LR','T3'],
                    ['T','LR','T3'],
                    ['D','SR','T3'],
                    ['D','SR','T3']
                    ];
    //通用改件列表
    var default_list=['Air Forced Engine Cooling',
                      'Air Cooling Ducts for Brakes',
                      'Rear Diffuser',
                      'Front Diffuser',
                      'Adjustable Rear Spoiler',
                      'Fast Road Brake Fluid',
                      'Braided Brake Hoses',
                      'Grooved and Drilled Brake Discs',
                      'Competition Racing Brake Pads',
                      'Brake Balance Bias Control',
                      'Brake Balance Bias Control',
                      '6 Pot Uprated Brakes',
                      'Ported and Polished Head',
                      'Competition Racing Fuel Pump',
                      'Competition Polished Throttle Body',
                      'Bored Out Engine + Forged Pistons',
                      'Front Mounted Intercooler',
                      'Stage Three Remap',
                      'Competition Racing Camshaft',
                      'Full Exhaust System',
                      'Stainless Steel 4-1 Manifold',
                      'Custom Forced Induction Kit',
                      'Super Octane Fuel Plus Nitrous',
                      'Polyurethane Bushings Front',
                      'Polyurethane Bushings Rear',
                      'Upper Front Strut Brace',
                      'Lower Front Strut Brace',
                      'Rear Strut Brace',
                      'Front Adjustable Tie Rods',
                      'Adjustable Rear Control arms',
                      'Quick Shift',
                      '4 Pin Differential',
                      'Competition Racing Clutch',
                      'Ultra-Light Flywheel',
                      'Strip Out',
                      'Racing Steering Wheel',
                      'Lightweight Flocked Dash',
                      'Polycarbonate Windows',
                      'Carbon Fiber Roof',
                      'Carbon Fiber Trunk',
                      'Carbon Fiber Hood',
                      'Ultra-Lightweight Alloys'];
    //各型号改建列表
    var T2_list = ['Stage Two Turbo kit'];
    var T3_list = ['Stage Three Turbo Kit'];
    var T_list = ['Adjustable Coilover Suspension','Track Tires'];
    var D_list = ['Group N Rally Suspension','Rally Tires'];
    var LRT_list = ['Paddle Shift Gearbox (Long Ratio)'];
    var SRT_list = ['Paddle Shift Gearbox (Short Ratio)'];
    var LRD_list = ['Rally Gearbox (Long Ratio)'];
    var SRD_list = ['Rally Gearbox (Short Ratio)'];
    //地图列表
    var D_MAPS = ['Parkland',
                  'Two Islands',
                  'Hammerhead',
                  'Stone Park',
                  'Mudpit'
                 ];
    var D_MAP_RECOMMAND=['Edomondo Nsx [D,SR,T3]',
                         'Edomondo Nsx [D,SR,T3]',
                         'Edomondo Nsx [D,SR,T3]',
                         'Echo R8 [D,SR,T3]',
                         'Colina Tanprice [D,SR,T3]'
                        ]
    var T_MAPS = ['Industrial',
                  'Vector',
                  'Meltdown',
                  'Uptown',
                  'Withdrawal',
                  'Speedway',
                  'Underdog',
                  'Commerce',
                  'Sewage',
                  'Docks',
                  'Convict'
                 ];
    var T_MAP_RECOMMAND=['Edomondo Nsx [T,SR,T3]',
                         'Edomondo Nsx [T,SR,T3]',
                         'Edomondo Nsx [T,SR,T3]',
                         'Lambrini Torobravo [T,LR,T3]',
                         'Veloria LFA [T,LR,T3]',
                         'Veloria LFA [T,LR,T3]',
                         'Edomondo Nsx [T,SR,T2]',
                         'Edomondo Nsx [T,SR,T2]',
                         'Edomondo Nsx [T,SR,T2]',
                         'Volt GT [T,LR,T3]',
                         'Mercia SLR [T,LR,T3]'
                        ]

    //界面
    //改装确定
    var selectElement = document.createElement("select");
    var outputButton = document.createElement("button");
    outputButton.textContent = "确定";
    outputButton.style.marginLeft = "10px"
    outputButton.className = "torn-btn black";
    //改装刷新
    var refreshButton = document.createElement("button");
    refreshButton.textContent = "刷新";
    refreshButton.className = "torn-btn black";
    refreshButton.style.marginLeft = "10px";
    //自动比赛配置
    var configButton = document.createElement("div");
    configButton.textContent = "配置";
    configButton.className = "torn-btn car-set";

    // 新增：攻略按钮
    var guideButton = document.createElement("div");
    guideButton.textContent = "攻略";
    guideButton.className = "torn-btn car-guide";
    guideButton.style.marginLeft = "10px";
    guideButton.addEventListener("click", function() {
        // 新标签打开飞书文档
        var win = window.open('https://smth-torncity.feishu.cn/docx/YtKsdik8IoDmx6xa92zc2ZBGnZg', '_blank');
        if (win) { win.opener = null; }
    });
    //自动开始比赛
    var startRaceButton = document.createElement('li');
    startRaceButton.textContent = '开始比赛';
    startRaceButton.className = "torn-btn car-start";
    //改车
    var changeCarButton = document.createElement('li');
    changeCarButton.textContent = '点我！';
    changeCarButton.className = "torn-btn car-change";

    var table;

    var resultArray = [];

    var combinedMaps = D_MAPS.concat(T_MAPS);

    function waitForElementToAppear(className, callback) {
        var interval = setInterval(function() {
            var element = document.querySelector('.' + className);
            if (element) {
                clearInterval(interval);
                callback();
            }
        }, 100);
    }

    //创建改装选项
    function createOptions() {
        for (var i = 0; i < options.length; i++) {
            var option = document.createElement("option");
            option.text = options[i];
            selectElement.add(option);
        }
    }

    //当前生效的方案清单，买件后重染用
    var currentLists = [];
    //统计文字
    var summaryElement = document.createElement('span');
    summaryElement.className = 'mod-summary';
    summaryElement.style.marginLeft = '10px';
    summaryElement.style.fontSize = '13px';
    summaryElement.style.color = '#fff';

    //取格子里的零件名
    function getPartTitle(box) {
        var titleElement = box.querySelector('.title.t-overflow') || box.querySelector('.title');
        return titleElement ? titleElement.textContent.trim() : '';
    }

    //零件名归一化：大小写、多余空格都不影响匹配
    function normalizeName(name) {
        return String(name).toLowerCase().replace(/\s+/g, ' ').trim();
    }

    //判断该零件是否已经拥有：购买区被隐藏 / 没有 Buy 链接
    function isPartOwned(box) {
        var desc = box.querySelector('.desc');
        if (!desc) return true;
        if (desc.classList.contains('hide')) return true;
        return !box.querySelector('.buy-link');
    }

    //应用元素改色
    function applyColorToSelectedElements(outputLists) {
        currentLists = outputLists || currentLists;
        var boxes = document.querySelectorAll('.box-wrap');
        var needCount = 0;
        var ownedCount = 0;
        var matched = {};
        var wanted = {};
        for (var w = 0; w < currentLists.length; w++) {
            wanted[normalizeName(currentLists[w])] = true;
        }

        for (var i = 0; i < boxes.length; i++) {
            var box = boxes[i];
            var title = getPartTitle(box);
            var bg = box.querySelector('.bg-wrap');
            var flag = box.querySelector('.mod-flag');

            var key = normalizeName(title);
            if (!title || !wanted[key]) {
                box.style.outline = '';
                if (bg) {
                    bg.style.backgroundColor = '';
                    bg.style.boxShadow = '';
                }
                if (flag) flag.parentNode.removeChild(flag);
                continue;
            }
            matched[key] = true;

            var owned = isPartOwned(box);
            if (owned) {
                ownedCount++;
            } else {
                needCount++;
            }

            //.bg-wrap 盖在 .box-wrap 之上，底色要刷在它身上才看得见
            if (bg) {
                if (window.getComputedStyle(bg).position === 'static') {
                    bg.style.position = 'relative';
                }
                //格子本身有底纹图，底色会被盖住，所以再加一层 inset 阴影染色
                bg.style.backgroundColor = owned ? 'rgba(46, 204, 113, 0.45)' : 'rgba(255, 140, 0, 0.5)';
                bg.style.boxShadow = 'inset 0 0 0 9999px ' + (owned ? 'rgba(46, 204, 113, 0.22)' : 'rgba(255, 140, 0, 0.26)');
            }
            box.style.outline = '2px solid ' + (owned ? '#2ecc71' : '#ff9800');
            box.style.outlineOffset = '-2px';

            if (!flag) {
                flag = document.createElement('div');
                flag.className = 'mod-flag';
                (bg || box).appendChild(flag);
            }
            flag.textContent = owned ? '已有' : '需买';
            flag.style.cssText = 'position:absolute;top:0;right:0;padding:1px 6px;font-size:11px;' +
                'line-height:16px;border-radius:0 0 0 4px;color:#fff;pointer-events:none;z-index:99;' +
                'background:' + (owned ? '#2e9370' : '#e07b00');
        }

        var missing = [];
        for (var m = 0; m < currentLists.length; m++) {
            var name = currentLists[m];
            if (!matched[normalizeName(name)] && missing.indexOf(name) === -1) missing.push(name);
        }

        if (needCount + ownedCount === 0) {
            summaryElement.textContent = '本方案零件未找到';
        } else {
            summaryElement.textContent = '需买 ' + needCount + ' 件 / 已有 ' + ownedCount + ' 件' +
                (missing.length ? ' / 未找到 ' + missing.length + ' 种' : '');
        }
        summaryElement.title = missing.length ? '页面没找到：' + missing.join('、') : '';
    }

    //改装确认点击事件
    function handleButtonClick() {
        var selectedOption = selectElement.options[selectElement.selectedIndex].text;
        var selectedIndex = options.indexOf(selectedOption);
        if (selectedIndex !== -1) {
            var selectedCarType = car_type[selectedIndex];
            var outputLists = [];
            outputLists.push(...default_list);
            if (selectedCarType.includes('T')) {
                outputLists.push(...T_list);
            }
            if (selectedCarType.includes('T2')) {
                outputLists.push(...T2_list);
            }
            if (selectedCarType.includes('T3')) {
                outputLists.push(...T3_list);
            }
            if (selectedCarType.includes('D')) {
                outputLists.push(...D_list);
            }

            if (selectedCarType.includes('SR') && selectedCarType.includes('T')) {
                outputLists.push(...SRT_list);
            } else if (selectedCarType.includes('LR') && selectedCarType.includes('T')) {
                outputLists.push(...LRT_list);
            } else if (selectedCarType.includes('LR') && selectedCarType.includes('D')) {
                outputLists.push(...LRD_list);
            } else if (selectedCarType.includes('SR') && selectedCarType.includes('D')) {
                outputLists.push(...SRD_list);
            }
            resetBackgroundColors();
            applyColorToSelectedElements(outputLists);
        }
    }

    //重置改装背景
    function resetBackgroundColors() {
        var boxWrapElements = document.querySelectorAll('div.box-wrap');
        for (var i = 0; i < boxWrapElements.length; i++) {
            boxWrapElements[i].style.background = ""; // Reset background color
            boxWrapElements[i].style.outline = "";
        }
        var bgElements = document.querySelectorAll('.box-wrap .bg-wrap');
        for (var j = 0; j < bgElements.length; j++) {
            bgElements[j].style.backgroundColor = "";
            bgElements[j].style.boxShadow = "";
        }
        var flags = document.querySelectorAll('.mod-flag');
        for (var k = 0; k < flags.length; k++) {
            flags[k].parentNode.removeChild(flags[k]);
        }
        summaryElement.textContent = '';
        currentLists = [];
    }

    //插入改装选单
    function insertSelectBox() {
        var elements = document.querySelectorAll('.title-black.top-round.m-top10');

        for (var i = 0; i < elements.length; i++) {
            if (elements[i].textContent === "Available Categories") {
                elements[i].appendChild(selectElement);
                elements[i].appendChild(outputButton);
                elements[i].appendChild(refreshButton);
                elements[i].appendChild(summaryElement);
                clearInterval(intervalId); // Stop the continuous checking
                break;
            }
        }
    }



    //配置按钮点击事件
    function handleConfigButtonClick() {
        var carsIcon = document.querySelector('.icon.cars');
        if (carsIcon) {
             carsIconClick();
        }else{
             throw new Error('can not find page.')
        }

        var existingTable = document.querySelector('table.carmap-table');
        if (existingTable) {
            existingTable.remove();
        }
        var existingSaveButton = document.querySelector('.car-save');
        if (existingSaveButton) {
            existingSaveButton.remove();
        }
        var existingLoadButton = document.querySelector('.car-load');
        if (existingLoadButton) {
            existingLoadButton.remove();
        }
        waitForElementToAppear('enlist-wrap', function() {
            resultArray = []
            checkcarname();
            createTable()
        });

    }


    //移动cars Icon
    function carsIconClick() {
        var carsIcon = document.querySelector('li a.link.btn-action-tab[tab-value="cars"]').parentNode;
        var setButton = document.querySelector('.car-set');
        setButton.parentNode.insertBefore(carsIcon, setButton);

        carsIcon.classList.add('torn-btn');

        var titleElement = carsIcon.querySelector('.title');
        if (titleElement) {
            titleElement.textContent = '点我!';
        }
        carsIcon.addEventListener("click", carsIconback);
    }

    //归还cars Icon
    function carsIconback(){

        var carsIcon = document.querySelector('li a.link.btn-action-tab[tab-value="cars"]').parentNode;
        var beforeCarsIcon = document.querySelector('li a.link.btn-action-tab[tab-value="parts"]').parentNode;
        beforeCarsIcon.parentNode.insertBefore(carsIcon, beforeCarsIcon);

        carsIcon.classList.remove('torn-btn');

        var titleElement = carsIcon.querySelector('.title');
        if (titleElement) {
            titleElement.textContent = 'Your Cars';
        }
    }

    //获取已有车名
    function checkcarname() {
        var infoContents = document.querySelectorAll('.info-content');
        infoContents.forEach(function(infoContent) {
            var modelElement = infoContent.querySelector('.model');
            var modelInfo = modelElement ? modelElement.textContent.trim() : '';

            var nameDashlElement= infoContent.querySelector('.car-name-dash')
            var nameDashInfo = nameDashlElement ? nameDashlElement.textContent : '';

            var carNameElement = infoContent.querySelectorAll('span')[4].querySelectorAll('span')[1];
            var carNameInfo = carNameElement ? carNameElement.textContent.trim() : '';

            if (!nameDashInfo){
                carNameInfo=''
            }
            var combinedInfo = modelInfo + nameDashInfo + carNameInfo;
            resultArray.push(combinedInfo);
        });
        console.log(resultArray)

    }

    //创建表格
    // 根据地图名返回推荐车型
    function getRecommendation(map) {
        if (D_MAPS.includes(map)) {
            const i = D_MAPS.indexOf(map);
            return D_MAP_RECOMMAND[i] || '';
        } else if (T_MAPS.includes(map)) {
            const i = T_MAPS.indexOf(map);
            return T_MAP_RECOMMAND[i] || '';
        }
        return '';
    }

    // 创建表格
    function createTable() {
        table = document.createElement('table');
        table.className = 'carmap-table';
        table.style.backgroundColor = '#FFF5F7';

        // 表头
        var headRow = document.createElement('tr');
        headRow.className = 'head';
        var th1 = createTableCell('地图');
        var th2 = createTableCell('选车');
        var th3 = createTableCell('推荐');

        headRow.appendChild(th1);
        headRow.appendChild(th2);
        headRow.appendChild(th3);
        table.appendChild(headRow);

        var options = resultArray;

        combinedMaps.forEach(function(map) {
            var row = document.createElement('tr');

            // 地图名
            var td1 = createTableCell(map);

            // 选车下拉
            var td2 = document.createElement('td');
            var select = document.createElement('select');

            options.forEach(function(optionText) {
                var option = document.createElement('option');
                option.text = optionText;
                select.add(option);
            });

            td2.appendChild(select);

            // 推荐列（根据地图匹配）
            var td3 = document.createElement('td');
            var rec = getRecommendation(map) || '—';
            td3.textContent = rec;

            row.appendChild(td1);
            row.appendChild(td2);
            row.appendChild(td3);

            // 行底色
            if (D_MAPS.includes(map)) {
                row.style.backgroundColor = '#D2B48C'; // 浅棕色
            } else if (T_MAPS.includes(map)) {
                row.style.backgroundColor = '#D3D3D3'; // 浅灰色
            }

            table.appendChild(row);
        });

        var tornBtn = document.querySelector('.torn-btn.car-set');
        tornBtn.parentNode.insertBefore(table, tornBtn.nextSibling);

        createSaveButton();
        createLoadButton();
    }

    //保存按钮
    function createSaveButton() {
        var tornBtnCarSet = document.querySelector('.torn-btn.car-set');
        var saveButton = document.createElement('div');
        saveButton.textContent = '保存';
        saveButton.className = "torn-btn car-save";
        saveButton.addEventListener('click', saveTableData);

        tornBtnCarSet.parentNode.insertBefore(saveButton, tornBtnCarSet.nextSibling);
    }

    //读取按钮
    function createLoadButton() {
        var tornBtnCarSet = document.querySelector('.torn-btn.car-set');
        var loadButton = document.createElement('div');
        loadButton.textContent = '读取';
        loadButton.className = "torn-btn car-load";
        loadButton.addEventListener('click', loadTableData);

        tornBtnCarSet.parentNode.insertBefore(loadButton, tornBtnCarSet.nextSibling.nextSibling);
    }

    //保存逻辑
    function saveTableData() {
        var tableData = getTableData();
        var json = JSON.stringify(tableData);
        localStorage.setItem('raceCarTableData', json);
    }

    //读取逻辑
    function loadTableData() {
        var json = localStorage.getItem('raceCarTableData');
        if (json) {
            var tableData = JSON.parse(json);
            setTableData(tableData);
        }
    }

    //获取表数据
    function getTableData() {
        var data = [];
        var rows = table.querySelectorAll('tr');
        for (var i = 1; i < rows.length; i++) {
            var cols = rows[i].querySelectorAll('td');
            var rowData = {
                position: cols[0].textContent,
                option: cols[1].querySelector('select').value
            };
            data.push(rowData);
        }
        return data;
    }

    //设置表数据
    function setTableData(data) {
        var rows = table.querySelectorAll('tr');
        for (var i = 1; i < rows.length; i++) {
            var cols = rows[i].querySelectorAll('td');
            cols[1].querySelector('select').value = data[i-1].option;
        }
    }

    //创建表
    function createTableCell(text) {
        var cell = document.createElement('td');
        cell.textContent = text;
        cell.style.border = '1px solid darkgray';
        cell.style.padding = '5px';
        cell.style.textAlign = 'center';
        return cell;
    }
    //开始比赛按钮 旧
    //function insertRaceButton_1() {
    //   var element = document.querySelector('.content-wrapper[role="main"]');

    //    var buttonContainer = document.createElement('div');
    //    buttonContainer.classList.add('button-container');

    //    buttonContainer.appendChild(startRaceButton);
    //    buttonContainer.appendChild(document.createElement('br'));
    //    buttonContainer.appendChild(configButton);


    //    element.appendChild(buttonContainer);

    //    configButton.addEventListener("click", handleConfigButtonClick);
    //    startRaceButton.addEventListener("click", handleStartButtonClick);
    //}

    //开始比赛按钮
    function insertRaceButton() {
        // 1. 查找目标 div
        var container = document.querySelector('.content-wrapper[role="main"]');

        // 2. 安全检查：确保元素存在
        if (!container) {
            console.error(' 未找到 .content-wrapper[role="main"]，按钮未插入！');
            return;
        }

        // 3. 创建一个按钮容器（用于布局）
        var buttonContainer = document.createElement('div');
        buttonContainer.classList.add('button-container');

        buttonContainer.appendChild(startRaceButton);
        buttonContainer.appendChild(document.createElement('br'));
        buttonContainer.appendChild(configButton);
        //2025-10-22 加入攻略按钮
        buttonContainer.appendChild(guideButton);

        // 5.  关键：插入到 div 的最前面
        container.insertBefore(buttonContainer, container.firstChild);

        // 或者使用更现代的写法（推荐）：
        // container.prepend(buttonContainer);

        // 6. 确保按钮的点击事件已绑定
        configButton.addEventListener("click", handleConfigButtonClick);
        startRaceButton.addEventListener("click", handleStartButtonClick);

        console.log('按钮已成功插入到 .content-wrapper 的最前面！');
    }


    //开始比赛逻辑
    function handleStartButtonClick() {
        var carsIcon = document.querySelector('li a.link.btn-action-tab[tab-value="race"]');
        if (carsIcon) {
            raceIconClick();


        }
    }

    //转移race Icon
    function raceIconClick() {
        var raceIcon = document.querySelector('li a.link.btn-action-tab[tab-value="race"]').parentNode;
        var startButton = document.querySelector('.car-start');
        startButton.parentNode.insertBefore(raceIcon, startButton);

        startButton.style.visibility = 'hidden';

        raceIcon.classList.add('torn-btn');
        raceIcon.style.visibility = 'hidden'

        var titleElement = raceIcon.querySelector('.title');
        if (titleElement) {
            titleElement.textContent = '点我!';
        }
        raceIcon.addEventListener("click", raceIconback);
        setTimeout(function() {
            raceIcon.style.visibility = 'visible';
        }, 300);

    }

    //归还race Icon
    function raceIconback(){
        var raceIcon = document.querySelector('li a.link.btn-action-tab[tab-value="race"]').parentNode;
        var infrontRaceIcon = document.querySelector('li a.link.btn-action-tab[tab-value="parts"]').parentNode;
        infrontRaceIcon.parentNode.insertBefore(raceIcon, infrontRaceIcon.nextSibling);

        raceIcon.classList.remove('torn-btn');

        var titleElement = raceIcon.querySelector('.title');
        if (titleElement) {
            titleElement.textContent = 'Official Events';
        }
        JoinButton();
    }
    //开始比赛
    function JoinButton() {
        var interval = setInterval(function() {

            var joinButton = document.querySelector('a.btn.torn-btn.btn-action-tab.btn-dark-bg[tab-value="race"][section-value="changeRacingCar"][step-value="getInRace"]');
            if (joinButton && joinButton.textContent === "JOIN A RACING EVENT") {
                clearInterval(interval);
                joinIconClick();
            }
        }, 100);
    }

    //转移join
    function joinIconClick() {
        var joinIcon = document.querySelector('a.btn.torn-btn.btn-action-tab.btn-dark-bg[tab-value="race"]').parentNode;
        var startButton = document.querySelector('.car-start');
        startButton.parentNode.insertBefore(joinIcon, startButton);

        startButton.style.visibility = 'hidden';

        joinIcon.style.visibility = 'hidden';
        joinIcon.classList.add("torn-btn");

        joinIcon.addEventListener("click",checkClassAndExecute);

        setTimeout(function() {
            joinIcon.style.visibility = 'visible';
        }, 100);

    }
    function checkClassAndExecute() {
        var checkInterval = setInterval(function() {

            var element = document.getElementsByClassName("enlisted-btn-wrap");
            if (element) {
                clearInterval(checkInterval);
                chooseCar();
            }
        }, 100);
    }




    function chooseCar(){
        var joinIcon = document.querySelector('a.btn.torn-btn.btn-action-tab.btn-dark-bg[tab-value="race"]');
        document.getElementsByClassName("btn-wrap silver c-pointer torn-btn")[0].remove()

        joinIcon.remove();
        var optionRaceCar='';
        var interval2 = setInterval(function() {
            var mapname = document.getElementsByClassName("enlisted-btn-wrap")[0].textContent.trim().split('-')[0].trim()
            if (mapname) {
                clearInterval(interval2);

                var cachedTableData = JSON.parse(localStorage.getItem('raceCarTableData'));
                if (cachedTableData && cachedTableData.length > 0) {
                    var matchedRow = cachedTableData.find(function(row) {
                        return row.position === mapname;
                    });
                    if (matchedRow) {
                        console.log('找到匹配项');
                        console.log('对应的 option:', matchedRow.option);
                        optionRaceCar=matchedRow.option
                        var infoContents = document.querySelectorAll('.info-content');

                        infoContents.forEach(function(infoContent) {
                            var modelElement = infoContent.querySelector('.model');
                            var modelInfo = modelElement ? modelElement.textContent.trim() : '';

                            var nameDashlElement= infoContent.querySelector('.car-name-dash')
                            var nameDashInfo = nameDashlElement ? nameDashlElement.textContent : '';

                            var carNameElement = infoContent.querySelectorAll('span')[3].querySelectorAll('span')[1];
                            var carNameInfo = carNameElement ? carNameElement.textContent.trim() : '';

                            if (!nameDashInfo){
                                carNameInfo=''
                            }

                            var listCarName = modelInfo + nameDashInfo + carNameInfo;

                            var useThisCarLink = infoContent.querySelector('a.enlist-link.remove.btn-action-tab');
                            console.log(listCarName+" 对比 " + optionRaceCar)
                            if (listCarName === optionRaceCar) {
                                console.log(listCarName)
                                console.log(useThisCarLink)
                                console.log("对比成功")

                                  //转移cars Icon
                                var startButton = document.querySelector('.car-start');
                                startButton.parentNode.insertBefore(changeCarButton, startButton);
                                changeCarButton.addEventListener("click", function() {
                                    window.location.href="https://www.torn.com"+useThisCarLink.getAttribute('href')
                                });


                                last()
                            }
                        });
                    } else {
                        console.log('未找到匹配项');
                    }
                } else {
                    console.log('缓存中没有表格数据');
                }

                if (matchedRow) {
                    console.log('找到匹配项');
                    console.log('对应的 option:', matchedRow.option);
                    // 这里可以进行相应的操作
                } else {
                    console.log('未找到匹配项');
                }
            } else {
                console.log('缓存中没有表格数据');
            }
        }
                                    , 500);}

    function last(){
        console.log("开始比赛")
        lastIcon.remove();
        var startButton = document.querySelector('.car-start');
        startButton.style.visibility = 'visible';
    }

    var lastIcon=''
    var intervalId = setInterval(insertSelectBox, 1000);

    //买完一件后自动重染。页面上的购买链接是 .buy-link，旧的 data-ng-click="buyConfirmed" 已不存在
    document.addEventListener('click', function(event) {
        var target = event.target;
        if (!target || !target.closest) return;
        if (!target.closest('.buy-link')) return;
        //购买确认框可能还要等一会儿，分两拍重染
        [1200, 3500].forEach(function(delay) {
            setTimeout(function() {
                if (currentLists.length) applyColorToSelectedElements(currentLists);
            }, delay);
        });
    }, true);

    insertRaceButton()
    createOptions();
    outputButton.addEventListener("click", handleButtonClick);
    refreshButton.addEventListener("click", resetBackgroundColors);

})();