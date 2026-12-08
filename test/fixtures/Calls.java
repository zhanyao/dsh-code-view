package com.example.orders;

import com.example.users.UserService;
import com.example.common.Money;

import static com.example.util.Checks.requireNonNull;

/** Fixture for call-site extraction: field, local, static and chained calls. */
public class OrderService {

  private final OrderRepository orderRepository;
  private final UserService userService;
  private final Money total = new Money(0);

  public OrderService(OrderRepository orderRepository, UserService userService) {
    this.orderRepository = orderRepository;
    this.userService = userService;
  }

  public Order place(OrderRequest request) {
    requireNonNull(request);
    Order order = new Order(request.getId());
    order.setAmount(Money.of(request.getAmount()));
    userService.find(request.getUserId()).orElseThrow();
    save(order);
    return order;
  }

  private void save(Order order) {
    orderRepository.insert(order);
    audit("created", order.getId());
  }

  private void audit(String action, long id) {
  }
}
