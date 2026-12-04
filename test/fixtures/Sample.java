package com.example.order;

import java.util.List;
import org.springframework.web.bind.annotation.*;
import static com.example.util.Orders.byId;

/**
 * Order endpoints. Second sentence stays out of the summary.
 */
@RestController
@RequestMapping("/orders")
public class OrderController extends BaseController implements OrderApi {

    private static final Logger log = LoggerFactory.getLogger(OrderController.class);

    @Autowired
    private OrderService orderService;

    private final java.util.Map<String, List<Order>> cache = new java.util.HashMap<>();

    /**
     * Create one order.
     *
     * @param request body
     */
    @PostMapping("/orders")
    public Result<OrderVO> createOrder(@RequestBody CreateOrderReq request) {
        Order order = orderService.create(request);
        log.info("created {}", order.getId());
        return Result.ok(toVO(order));
    }

    @GetMapping("/orders/{id}")
    public Result<OrderVO> get(@PathVariable Long id) {
        return Result.ok(orderService.get(id));
    }

    enum Status {
        NEW("new"), PAID("paid");

        private final String code;

        Status(String code) {
            this.code = code;
        }
    }
}
